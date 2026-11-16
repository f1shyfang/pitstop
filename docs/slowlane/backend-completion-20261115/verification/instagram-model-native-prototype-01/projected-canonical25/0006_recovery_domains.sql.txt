-- Reconciled from 0003_brand.sql; historical fixture kept unchanged.
-- Reserved Brand migration 0003. The coordinator must serialize the shared
-- Drizzle journal before integration. Identity owns identity_workspaces(id).
CREATE TABLE brand_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  website jsonb,
  fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  selling_mode varchar(16) NOT NULL DEFAULT 'products' CHECK (selling_mode IN ('products', 'service')),
  service_description jsonb,
  pronunciation jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_profiles_workspace_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT brand_profiles_identity_workspace_fk FOREIGN KEY (workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE
);
--> statement-breakpoint


CREATE TABLE brand_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  kind varchar(8) NOT NULL CHECK (kind IN ('do', 'dont')),
  text varchar(500) NOT NULL,
  normalized_text varchar(500) NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_rules_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_rules_profile_kind_normalized_uq UNIQUE (profile_id, kind, normalized_text),
  CONSTRAINT brand_rules_profile_kind_ordinal_uq UNIQUE (profile_id, kind, ordinal)
);
--> statement-breakpoint

CREATE INDEX brand_rules_workspace_profile_idx ON brand_rules(workspace_id, profile_id);
--> statement-breakpoint


CREATE TABLE brand_promotions (
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  text varchar(2000) NOT NULL,
  last_day date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_promotions_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_promotions_profile_uq UNIQUE (profile_id)
);
--> statement-breakpoint

CREATE INDEX brand_promotions_workspace_profile_idx ON brand_promotions(workspace_id, profile_id);
--> statement-breakpoint


CREATE TABLE brand_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  name varchar(200) NOT NULL,
  description varchar(4000) NOT NULL DEFAULT '',
  price_display varchar(200) NOT NULL DEFAULT '',
  archived_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_products_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_products_workspace_id_uq UNIQUE (workspace_id, id),
  CONSTRAINT brand_products_workspace_profile_id_uq UNIQUE (workspace_id, profile_id, id)
);
--> statement-breakpoint

CREATE INDEX brand_products_workspace_profile_active_idx ON brand_products(workspace_id, profile_id, archived_at);
--> statement-breakpoint


CREATE TABLE brand_command_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  operation varchar(80) NOT NULL,
  payload_hash varchar(64) NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_command_receipts_scope_key_uq UNIQUE (workspace_id, actor_id, idempotency_key),
  CONSTRAINT brand_command_receipts_identity_workspace_fk FOREIGN KEY (workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE
);
--> statement-breakpoint

CREATE INDEX brand_command_receipts_created_idx ON brand_command_receipts(created_at);
--> statement-breakpoint


CREATE TABLE brand_refresh_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  initiated_by uuid NOT NULL,
  website_snapshot varchar(2048) NOT NULL,
  base_knowledge_revision integer NOT NULL CHECK (base_knowledge_revision >= 0),
  job_revision integer NOT NULL DEFAULT 1 CHECK (job_revision > 0),
  status varchar(16) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'dismissed', 'applied')),
  suggestions jsonb NOT NULL DEFAULT '[]'::jsonb,
  adapter_version varchar(100),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 2),
  lease_expires_at timestamptz,
  claim_token uuid,
  error_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_refresh_jobs_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE
);
--> statement-breakpoint

CREATE INDEX brand_refresh_jobs_workspace_profile_idx ON brand_refresh_jobs(workspace_id, profile_id, created_at);
--> statement-breakpoint


CREATE TABLE brand_media_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  asset_version varchar(160) NOT NULL,
  usage varchar(32) NOT NULL CHECK (usage IN ('logo','product_image','general_photo','general_footage','past_ad','demo','pronunciation')),
  product_id uuid,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT brand_media_links_profile_fk FOREIGN KEY (workspace_id, profile_id) REFERENCES brand_profiles(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_media_links_product_fk FOREIGN KEY (workspace_id, profile_id, product_id) REFERENCES brand_products(workspace_id, profile_id, id) ON DELETE CASCADE,
  CONSTRAINT brand_media_links_collection_valid CHECK ((usage = 'product_image' AND product_id IS NOT NULL) OR (usage <> 'product_image' AND product_id IS NULL))
);
--> statement-breakpoint

CREATE INDEX brand_media_links_workspace_profile_idx ON brand_media_links(workspace_id, profile_id);
--> statement-breakpoint

CREATE INDEX brand_media_links_product_idx ON brand_media_links(workspace_id, profile_id, product_id, ordinal);
--> statement-breakpoint

CREATE UNIQUE INDEX brand_media_links_collection_asset_no_product_uq ON brand_media_links(workspace_id, profile_id, usage, asset_id) WHERE product_id IS NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX brand_media_links_collection_asset_product_uq ON brand_media_links(workspace_id, profile_id, product_id, asset_id) WHERE product_id IS NOT NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX brand_media_links_collection_order_no_product_uq ON brand_media_links(workspace_id, profile_id, usage, ordinal) WHERE product_id IS NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX brand_media_links_collection_order_product_uq ON brand_media_links(workspace_id, profile_id, product_id, ordinal) WHERE product_id IS NOT NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX brand_media_links_pronunciation_one_uq ON brand_media_links(workspace_id, profile_id) WHERE usage = 'pronunciation';
--> statement-breakpoint
-- Reconciled from 0004_intelligence.sql; historical fixture kept unchanged.
-- Domain-owned payload only. Root registers the 0004 prefix in the shared journal.
-- Identity 0002 publishes identity_workspaces(id) and users(id); this payload
-- binds to those shared authorities and does not recreate either table.
CREATE TABLE intelligence_workspace_state (
  workspace_id uuid PRIMARY KEY, generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  audience_set_version integer NOT NULL DEFAULT 1 CHECK (audience_set_version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE intelligence_competitors (
  workspace_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), name varchar(160) NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  normalized_website varchar(2048), description varchar(4000) NOT NULL DEFAULT '', meta_page_id varchar(64), version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz,
  PRIMARY KEY(workspace_id,id), CHECK (normalized_website IS NULL OR length(normalized_website)<=2048),CHECK(meta_page_id IS NULL OR meta_page_id ~ '^[0-9]{1,32}$')
);
--> statement-breakpoint

CREATE UNIQUE INDEX intelligence_competitors_active_site_uq ON intelligence_competitors(workspace_id,normalized_website) WHERE archived_at IS NULL AND normalized_website IS NOT NULL;
--> statement-breakpoint

CREATE INDEX intelligence_competitors_active_idx ON intelligence_competitors(workspace_id,created_at,id) WHERE archived_at IS NULL;
--> statement-breakpoint

CREATE TABLE intelligence_audiences (
  workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),client_row_key varchar(128),name varchar(160) NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 160),normalized_name varchar(320) NOT NULL,
  description varchar(4000) NOT NULL DEFAULT '',position integer NOT NULL CHECK(position>=0),version integer NOT NULL DEFAULT 1 CHECK(version>0),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),archived_at timestamptz,
  PRIMARY KEY(workspace_id,id),CHECK(position>=0),CHECK(version>0),CHECK(length(btrim(normalized_name)) BETWEEN 1 AND 320)
);
--> statement-breakpoint

CREATE UNIQUE INDEX intelligence_audiences_active_name_uq ON intelligence_audiences(workspace_id,normalized_name) WHERE archived_at IS NULL;
--> statement-breakpoint

CREATE INDEX intelligence_audiences_order_idx ON intelligence_audiences(workspace_id,position) WHERE archived_at IS NULL;
--> statement-breakpoint

CREATE TABLE intelligence_evidence (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),kind varchar(32) NOT NULL CHECK(kind IN ('manual_customer','competitor_ad','trend_source')),
 origin varchar(16) NOT NULL CHECK(origin IN ('manual','provider')),provider varchar(48),provider_version varchar(64),external_id varchar(256),identity_digest varchar(128),current_revision integer NOT NULL DEFAULT 1 CHECK(current_revision>0),version integer NOT NULL DEFAULT 1 CHECK(version>0),redacted_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,id)
);
--> statement-breakpoint

CREATE UNIQUE INDEX intelligence_evidence_provider_identity_uq ON intelligence_evidence(workspace_id,provider,provider_version,external_id) WHERE provider IS NOT NULL AND provider_version IS NOT NULL AND external_id IS NOT NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX intelligence_evidence_digest_identity_uq ON intelligence_evidence(workspace_id,provider,provider_version,identity_digest) WHERE provider IS NOT NULL AND provider_version IS NOT NULL AND external_id IS NULL AND identity_digest IS NOT NULL;
--> statement-breakpoint

CREATE TABLE intelligence_evidence_revisions (
 workspace_id uuid NOT NULL,evidence_id uuid NOT NULL,revision integer NOT NULL CHECK(revision>0),excerpt varchar(10000),payload jsonb,reference_url varchar(2048),observed_at timestamptz,captured_at timestamptz NOT NULL DEFAULT now(),origin varchar(16) NOT NULL,provider varchar(48),provider_version varchar(64),external_id varchar(256),dedupe_digest varchar(128),
 PRIMARY KEY(workspace_id,evidence_id,revision),FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id),CHECK(payload IS NULL OR octet_length(payload::text)<=65536)
);
--> statement-breakpoint

CREATE TABLE intelligence_insights (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),kind varchar(16) NOT NULL CHECK(kind IN ('customer','trend')),title varchar(200) NOT NULL,body varchar(10000) NOT NULL,derivation varchar(16) NOT NULL CHECK(derivation IN ('manual','provider')),status varchar(16) NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','accepted','stale','archived','redacted')),provider_metadata jsonb,version integer NOT NULL DEFAULT 1 CHECK(version>0),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE intelligence_insight_sources (
 workspace_id uuid NOT NULL,insight_id uuid NOT NULL,evidence_id uuid NOT NULL,revision integer NOT NULL,PRIMARY KEY(workspace_id,insight_id,evidence_id),FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id),FOREIGN KEY(workspace_id,evidence_id,revision) REFERENCES intelligence_evidence_revisions(workspace_id,evidence_id,revision)
);
--> statement-breakpoint

CREATE TABLE intelligence_research_jobs (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),requested_by uuid NOT NULL,type varchar(32) NOT NULL CHECK(type IN ('competitor_ads','customer_analysis','trends','customer_sources','trend_sources')),scope_hash varchar(128) NOT NULL,input_refs jsonb NOT NULL,provider varchar(48) NOT NULL,config_revision varchar(64) NOT NULL,state varchar(16) NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','partial','failed','cancelled')),attempt integer NOT NULL DEFAULT 0 CHECK(attempt BETWEEN 0 AND 1),fencing_token uuid,lease_until timestamptz,queued_at timestamptz NOT NULL DEFAULT now(),started_at timestamptz,finished_at timestamptz,safe_reason varchar(64),provider_request_id varchar(256),generation integer NOT NULL,billing_state varchar(16) NOT NULL DEFAULT 'not_required',billing_reference varchar(256),PRIMARY KEY(workspace_id,id)
);
--> statement-breakpoint

ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_lifecycle_ck CHECK ((state='queued' AND started_at IS NULL AND finished_at IS NULL) OR (state='running' AND started_at IS NOT NULL AND finished_at IS NULL) OR (state IN ('succeeded','partial','failed','cancelled') AND finished_at IS NOT NULL));
--> statement-breakpoint

CREATE UNIQUE INDEX intelligence_jobs_active_scope_uq ON intelligence_research_jobs(workspace_id,type,scope_hash) WHERE state IN ('queued','running');
--> statement-breakpoint

CREATE INDEX intelligence_jobs_queue_idx ON intelligence_research_jobs(queued_at) WHERE state IN ('queued','running');
--> statement-breakpoint

CREATE TABLE intelligence_research_job_inputs (
 workspace_id uuid NOT NULL,job_id uuid NOT NULL,position integer NOT NULL,target_type varchar(16) NOT NULL,competitor_id uuid,target_version integer,source_evidence_id uuid,source_revision integer,
 PRIMARY KEY(workspace_id,job_id,position),FOREIGN KEY(workspace_id,job_id) REFERENCES intelligence_research_jobs(workspace_id,id),FOREIGN KEY(workspace_id,competitor_id) REFERENCES intelligence_competitors(workspace_id,id),FOREIGN KEY(workspace_id,source_evidence_id,source_revision) REFERENCES intelligence_evidence_revisions(workspace_id,evidence_id,revision),
 CHECK(position>=0),CHECK((target_type='competitor' AND competitor_id IS NOT NULL AND target_version IS NOT NULL AND source_evidence_id IS NULL AND source_revision IS NULL) OR (target_type='source' AND competitor_id IS NULL AND target_version IS NULL AND source_evidence_id IS NOT NULL AND source_revision IS NOT NULL))
);
--> statement-breakpoint

CREATE TABLE intelligence_research_batches (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),job_id uuid NOT NULL,outcome varchar(16) NOT NULL CHECK(outcome IN ('succeeded','partial')),received_at timestamptz NOT NULL DEFAULT now(),returned_count integer NOT NULL CHECK(returned_count BETWEEN 0 AND 100),inserted_count integer NOT NULL CHECK(inserted_count BETWEEN 0 AND 100),incomplete_reason varchar(64),PRIMARY KEY(workspace_id,id),UNIQUE(workspace_id,job_id),FOREIGN KEY(workspace_id,job_id) REFERENCES intelligence_research_jobs(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE intelligence_batch_observations (
 workspace_id uuid NOT NULL,batch_id uuid NOT NULL,evidence_id uuid NOT NULL,revision integer NOT NULL,target_type varchar(16) NOT NULL,target_id uuid NOT NULL,competitor_id uuid,target_version integer NOT NULL CHECK(target_version>0),captured_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,batch_id,evidence_id,revision,target_type,target_id,target_version),FOREIGN KEY(workspace_id,batch_id) REFERENCES intelligence_research_batches(workspace_id,id),FOREIGN KEY(workspace_id,evidence_id,revision) REFERENCES intelligence_evidence_revisions(workspace_id,evidence_id,revision),FOREIGN KEY(workspace_id,competitor_id) REFERENCES intelligence_competitors(workspace_id,id),CHECK((target_type='competitor' AND competitor_id=target_id) OR (target_type<>'competitor' AND competitor_id IS NULL))
);
--> statement-breakpoint

CREATE TABLE intelligence_mutation_receipts (
 workspace_id uuid NOT NULL,actor_id uuid NOT NULL,operation varchar(64) NOT NULL,key varchar(128) NOT NULL,input_digest varchar(128),state varchar(16) NOT NULL DEFAULT 'committed' CHECK(state IN ('committed','scrubbed')),result jsonb,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,actor_id,operation,key),CHECK(state<>'scrubbed' OR (input_digest IS NULL AND result IS NULL))
);
--> statement-breakpoint

CREATE TABLE intelligence_receipt_sources (
 workspace_id uuid NOT NULL,actor_id uuid NOT NULL,operation varchar(64) NOT NULL,key varchar(128) NOT NULL,evidence_id uuid NOT NULL,insight_id uuid,PRIMARY KEY(workspace_id,actor_id,operation,key,evidence_id),FOREIGN KEY(workspace_id,actor_id,operation,key) REFERENCES intelligence_mutation_receipts(workspace_id,actor_id,operation,key),FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id),FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE intelligence_invalidation_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,generation integer NOT NULL,event_type varchar(16) NOT NULL CHECK(event_type IN ('corrected','redacted')),evidence_id uuid,insight_id uuid,destination varchar(48) NOT NULL,acknowledged_at timestamptz,consumer_receipt_id varchar(256),consumer_generation integer,attempts integer NOT NULL DEFAULT 0,safe_error varchar(64),created_at timestamptz NOT NULL DEFAULT now(),CHECK(acknowledged_at IS NULL OR (consumer_receipt_id IS NOT NULL AND consumer_generation>=generation))
);
--> statement-breakpoint

CREATE INDEX intelligence_outbox_pending_idx ON intelligence_invalidation_outbox(created_at) WHERE acknowledged_at IS NULL;
--> statement-breakpoint

ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_evidence_fk FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id);
--> statement-breakpoint

ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_insight_fk FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id);
--> statement-breakpoint


ALTER TABLE intelligence_workspace_state ADD CONSTRAINT intelligence_state_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_competitors ADD CONSTRAINT intelligence_competitor_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_audiences ADD CONSTRAINT intelligence_audience_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_evidence ADD CONSTRAINT intelligence_evidence_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_evidence_revisions ADD CONSTRAINT intelligence_revision_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_insights ADD CONSTRAINT intelligence_insight_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_insight_sources ADD CONSTRAINT intelligence_insight_source_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_requester_fk FOREIGN KEY(requested_by) REFERENCES users(id);
--> statement-breakpoint

ALTER TABLE intelligence_research_job_inputs ADD CONSTRAINT intelligence_job_input_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_research_batches ADD CONSTRAINT intelligence_batch_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_batch_observations ADD CONSTRAINT intelligence_observation_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_mutation_receipts ADD CONSTRAINT intelligence_receipt_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_mutation_receipts ADD CONSTRAINT intelligence_receipt_actor_fk FOREIGN KEY(actor_id) REFERENCES users(id);
--> statement-breakpoint

ALTER TABLE intelligence_receipt_sources ADD CONSTRAINT intelligence_receipt_source_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint

ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
--> statement-breakpoint
-- Reconciled from 0005_planning.sql; historical fixture kept unchanged.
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
--> statement-breakpoint

CREATE TABLE planning_objectives (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1), text varchar(2000) NOT NULL CHECK (length(btrim(text)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id, workspace_id), UNIQUE (workspace_id)
);
--> statement-breakpoint

CREATE TABLE planning_angles (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, audience_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1, name varchar(120) NOT NULL, description varchar(2000) NOT NULL,
  normalized_name varchar(120) NOT NULL, provenance varchar(16) NOT NULL CHECK (provenance IN ('manual','provider')),
  request_id uuid, archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id, workspace_id), CONSTRAINT planning_angles_version_positive CHECK (version >= 1)
);
--> statement-breakpoint

CREATE UNIQUE INDEX planning_angles_active_name_unique ON planning_angles(workspace_id,audience_id,normalized_name) WHERE archived_at IS NULL;
--> statement-breakpoint

CREATE INDEX planning_angles_audience_idx ON planning_angles(workspace_id,audience_id,created_at DESC,id DESC);
--> statement-breakpoint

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
--> statement-breakpoint

CREATE INDEX planning_campaigns_workspace_created_idx ON planning_campaigns(workspace_id,created_at DESC,id DESC);
--> statement-breakpoint

CREATE TABLE planning_campaign_angles (
  workspace_id uuid NOT NULL, campaign_id uuid NOT NULL, angle_id uuid NOT NULL, position integer NOT NULL CHECK (position BETWEEN 0 AND 49),
  PRIMARY KEY (workspace_id,campaign_id,angle_id), UNIQUE (workspace_id,campaign_id,position),
  FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id),
  FOREIGN KEY (angle_id,workspace_id) REFERENCES planning_angles(id,workspace_id)
);
--> statement-breakpoint

CREATE TABLE planning_campaign_accounts (
  workspace_id uuid NOT NULL, campaign_id uuid NOT NULL, kind varchar(16) NOT NULL CHECK (kind IN ('organic','paid')),
  account_id uuid NOT NULL, source_version varchar(120) NOT NULL,
  PRIMARY KEY (workspace_id,campaign_id,kind,account_id),
  FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id)
);
--> statement-breakpoint

CREATE TABLE planning_briefs (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, campaign_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision >= 1), source_campaign_version integer NOT NULL CHECK (source_campaign_version >= 1),
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1), snapshot jsonb NOT NULL,
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (id,workspace_id),
  UNIQUE (workspace_id,campaign_id,revision), CONSTRAINT planning_briefs_campaign_identity_unique UNIQUE (id,workspace_id,campaign_id), FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id),
  CONSTRAINT planning_briefs_source_version_positive CHECK (source_campaign_version >= 1),
  CHECK (octet_length(planning_canonical_jsonb(snapshot)) <= 32768)
);
--> statement-breakpoint

ALTER TABLE planning_campaigns ADD CONSTRAINT planning_campaign_current_brief_fk FOREIGN KEY (review_brief_id,workspace_id,id) REFERENCES planning_briefs(id,workspace_id,campaign_id);
--> statement-breakpoint

CREATE TABLE planning_brief_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, brief_id uuid NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('submitted','approved','superseded','archived')),
  actor_id uuid NOT NULL, campaign_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id,brief_id,kind),
  FOREIGN KEY (brief_id,workspace_id) REFERENCES planning_briefs(id,workspace_id)
);
--> statement-breakpoint

CREATE TABLE planning_threads (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, version integer NOT NULL DEFAULT 1,
  title varchar(120) NOT NULL, campaign_id uuid, next_sequence bigint NOT NULL DEFAULT 1 CHECK (next_sequence >= 1),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  PRIMARY KEY (id,workspace_id), FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id), CONSTRAINT planning_threads_version_positive CHECK (version >= 1)
);
--> statement-breakpoint

CREATE INDEX planning_threads_workspace_created_idx ON planning_threads(workspace_id,created_at DESC,id DESC);
--> statement-breakpoint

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
--> statement-breakpoint

ALTER TABLE planning_angles ADD CONSTRAINT planning_angles_request_fk FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id);
--> statement-breakpoint

CREATE INDEX planning_requests_recovery_idx ON planning_requests(state,next_attempt_at,lease_expires_at);
--> statement-breakpoint

CREATE INDEX planning_requests_workspace_created_idx ON planning_requests(workspace_id,created_at DESC,id DESC);
--> statement-breakpoint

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
--> statement-breakpoint

CREATE TABLE planning_message_media (
  workspace_id uuid NOT NULL, message_id uuid NOT NULL, media_id uuid NOT NULL, position integer NOT NULL CHECK (position BETWEEN 0 AND 9),
  PRIMARY KEY (workspace_id,message_id,media_id), UNIQUE (workspace_id,message_id,position),
  FOREIGN KEY (message_id,workspace_id) REFERENCES planning_messages(id,workspace_id)
);
--> statement-breakpoint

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
--> statement-breakpoint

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
--> statement-breakpoint

CREATE UNIQUE INDEX planning_billing_settlement_attempt_action_unique
  ON planning_billing_settlement_outbox(workspace_id,attempt_id,action);
--> statement-breakpoint

CREATE UNIQUE INDEX planning_billing_settlement_idempotency_unique
  ON planning_billing_settlement_outbox(workspace_id,idempotency_key);
--> statement-breakpoint

CREATE INDEX planning_billing_settlement_recovery_idx
  ON planning_billing_settlement_outbox(state,lease_expires_at,created_at);
--> statement-breakpoint

CREATE TABLE planning_suggestion_results (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, request_id uuid NOT NULL,
  suggestions jsonb NOT NULL CHECK (octet_length(planning_canonical_jsonb(suggestions)) <= 32768), adapter_id varchar(120) NOT NULL, model_id varchar(120) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id,request_id),
  FOREIGN KEY (request_id,workspace_id) REFERENCES planning_requests(id,workspace_id)
);
--> statement-breakpoint

CREATE TABLE planning_suggestion_acceptances (
  workspace_id uuid NOT NULL, result_id uuid NOT NULL, suggestion_index integer NOT NULL CHECK (suggestion_index BETWEEN 0 AND 4),
  angle_id uuid NOT NULL, actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,result_id,suggestion_index), FOREIGN KEY (result_id,workspace_id) REFERENCES planning_suggestion_results(id,workspace_id),
  FOREIGN KEY (angle_id,workspace_id) REFERENCES planning_angles(id,workspace_id)
);
--> statement-breakpoint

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
--> statement-breakpoint

CREATE TABLE planning_idempotency (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
  operation varchar(100) NOT NULL, key uuid NOT NULL, input_hash varchar(64) NOT NULL, result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
  PRIMARY KEY (id,workspace_id), UNIQUE (workspace_id,actor_id,operation,key)
);
--> statement-breakpoint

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
--> statement-breakpoint

CREATE TABLE planning_relay_policies (
  workspace_id uuid NOT NULL, place varchar(24) NOT NULL CHECK (place IN ('tiktok_direct','tiktok_inbox','instagram','youtube','warmed_tiktok','warmed_instagram','linkedin')),
  enabled boolean NOT NULL DEFAULT false, daily_limit integer NOT NULL DEFAULT 1 CHECK (daily_limit BETWEEN 1 AND 10), version integer NOT NULL DEFAULT 1 CONSTRAINT planning_relay_policy_version_positive CHECK (version>=1),
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid NOT NULL, PRIMARY KEY (workspace_id,place)
);
--> statement-breakpoint

CREATE TABLE planning_recommendation_receipts (
  id uuid NOT NULL DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, request_key uuid NOT NULL,
  input_hash varchar(64) NOT NULL, recommendation_id uuid NOT NULL, source_version varchar(120) NOT NULL,
  campaign_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (id,workspace_id),
  UNIQUE (workspace_id,request_key), FOREIGN KEY (campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id)
);
--> statement-breakpoint
-- Reconciled from 0006_creative.sql; historical fixture kept unchanged.
-- Creative owns this migration. Shared Drizzle journal/registry integration is
-- assigned to Identity/root and is intentionally not edited here.
CREATE TABLE creative_creatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  title varchar(200) NOT NULL,
  format_key varchar(120) NOT NULL,
  mode_key varchar(40) NOT NULL,
  origin jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK (mode_key IN ('slideshow', 'ai:image', 'ai:video', 'video', 'image'))
);
--> statement-breakpoint


CREATE TABLE creative_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  creative_id uuid NOT NULL,
  parent_variant_id uuid,
  script_revision_id uuid,
  created_by uuid NOT NULL,
  lifecycle varchar(24) NOT NULL DEFAULT 'draft'
    CHECK (lifecycle IN ('draft', 'queued', 'running', 'ready', 'failed', 'archived')),
  draft_input jsonb NOT NULL DEFAULT '{}'::jsonb,
  draft_input_hash varchar(64) NOT NULL DEFAULT repeat('0', 64),
  submitted_input jsonb,
  input_hash varchar(64),
  result_manifest jsonb,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CONSTRAINT creative_variants_creative_fk FOREIGN KEY (workspace_id, creative_id) REFERENCES creative_creatives(workspace_id, id),
  CONSTRAINT creative_variants_parent_fk FOREIGN KEY (workspace_id, parent_variant_id) REFERENCES creative_variants(workspace_id, id),
  CHECK ((submitted_input IS NULL) = (input_hash IS NULL))
);
--> statement-breakpoint


CREATE TABLE creative_scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  creative_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  language varchar(8) NOT NULL,
  body jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, creative_id, revision),
  UNIQUE (workspace_id, creative_id, id),
  FOREIGN KEY (workspace_id, creative_id) REFERENCES creative_creatives(workspace_id, id)
);
--> statement-breakpoint


ALTER TABLE creative_variants ADD CONSTRAINT creative_variants_script_revision_fk
  FOREIGN KEY (workspace_id, creative_id, script_revision_id)
  REFERENCES creative_scripts(workspace_id, creative_id, id);
--> statement-breakpoint


CREATE TABLE creative_annotation_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  caption varchar(5000) NOT NULL DEFAULT '',
  feedback varchar(20) CHECK (feedback IN ('good', 'not_for_us') OR feedback IS NULL),
  edited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, variant_id, revision),
  UNIQUE (workspace_id, variant_id, id),
  FOREIGN KEY (workspace_id, variant_id) REFERENCES creative_variants(workspace_id, id)
);
--> statement-breakpoint


CREATE TABLE creative_annotation_heads (
  workspace_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, variant_id),
  FOREIGN KEY (workspace_id, variant_id) REFERENCES creative_variants(workspace_id, id),
  FOREIGN KEY (workspace_id, variant_id, revision_id)
    REFERENCES creative_annotation_revisions(workspace_id, variant_id, id)
);
--> statement-breakpoint


CREATE TABLE creative_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  object_key text NOT NULL UNIQUE,
  storage_version text,
  source_job_id uuid,
  upload_token_hash varchar(64) CHECK (upload_token_hash IS NULL OR upload_token_hash ~ '^[0-9a-f]{64}$'),
  multipart_upload_id text,
  multipart_state varchar(24) NOT NULL DEFAULT 'create_pending' CHECK (multipart_state IN ('create_pending', 'uploading', 'complete_pending', 'complete', 'abort_pending', 'aborted', 'unknown')),
  part_size integer NOT NULL DEFAULT 8388608 CHECK (part_size BETWEEN 5242880 AND 16777216),
  expected_parts integer NOT NULL DEFAULT 1 CHECK (expected_parts BETWEEN 1 AND 20),
  reservation_id text,
  context varchar(32) NOT NULL CHECK (context IN ('library', 'composer', 'custom', 'ai_reference', 'persona_base', 'product_image', 'slideshow_member', 'demo_video', 'pronunciation_audio', 'generated_output')),
  original_name varchar(255),
  declared_bytes bigint NOT NULL CHECK (declared_bytes >= 0),
  byte_size bigint CHECK (byte_size >= 0),
  mime varchar(100),
  checksum_sha256 varchar(64),
  width integer,
  height integer,
  duration_ms integer,
  status varchar(16) NOT NULL DEFAULT 'staging' CHECK (status IN ('staging', 'validating', 'ready', 'rejected', 'archived')),
  upload_state varchar(24) NOT NULL DEFAULT 'initializing' CHECK (upload_state IN ('initializing', 'staging', 'receiving', 'uploaded', 'multipart_creating', 'multipart_uploading', 'multipart_completing', 'validating', 'quota_commit_pending', 'cleanup_pending', 'complete')),
  quota_state varchar(24) NOT NULL DEFAULT 'reserve_pending' CHECK (quota_state IN ('reserve_pending', 'reserved', 'commit_pending', 'committed', 'release_pending', 'released', 'unknown', 'deleted')),
  recovery_lease_token uuid,
  recovery_lease_until timestamptz,
  recovery_fence bigint NOT NULL DEFAULT 0 CHECK (recovery_fence >= 0),
  expires_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK (byte_size IS NULL OR byte_size <= 104857600),
  CHECK (context <> 'generated_output' OR (source_job_id IS NOT NULL AND reservation_id IS NOT NULL AND quota_state = 'committed')),
  CHECK ((recovery_lease_token IS NULL) = (recovery_lease_until IS NULL)),
  CHECK (status <> 'ready' OR (byte_size IS NOT NULL AND mime IS NOT NULL AND checksum_sha256 IS NOT NULL AND storage_version IS NOT NULL AND quota_state = 'committed' AND upload_state = 'complete')),
  CHECK (quota_state <> 'deleted' OR (status IN ('rejected', 'archived') AND upload_state = 'complete'))
);
--> statement-breakpoint


CREATE TABLE creative_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  name varchar(200) NOT NULL,
  media_type varchar(16) NOT NULL CHECK (media_type IN ('image', 'video')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
--> statement-breakpoint


CREATE TABLE creative_set_members (
  workspace_id uuid NOT NULL,
  set_id uuid NOT NULL,
  media_id uuid NOT NULL,
  media_version integer NOT NULL CHECK (media_version > 0),
  position integer NOT NULL CHECK (position >= 0 AND position < 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, set_id, media_id),
  UNIQUE (workspace_id, set_id, position),
  FOREIGN KEY (workspace_id, set_id) REFERENCES creative_sets(workspace_id, id),
  FOREIGN KEY (workspace_id, media_id) REFERENCES creative_media(workspace_id, id)
);
--> statement-breakpoint


CREATE TABLE creative_personas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by uuid NOT NULL,
  name varchar(200) NOT NULL,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  base_media_id uuid,
  base_media_version integer,
  base_reviewed_at timestamptz,
  training_artifact jsonb,
  training_job_id uuid,
  training_status varchar(16) NOT NULL DEFAULT 'draft' CHECK (training_status IN ('draft', 'quoted', 'training', 'ready', 'failed')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, base_media_id) REFERENCES creative_media(workspace_id, id),
  CHECK ((base_media_id IS NULL) = (base_media_version IS NULL)),
  CHECK (training_status NOT IN ('training', 'ready') OR (training_job_id IS NOT NULL AND base_media_id IS NOT NULL AND base_reviewed_at IS NOT NULL)),
  CHECK (training_status <> 'ready' OR training_artifact IS NOT NULL)
);
--> statement-breakpoint


CREATE TABLE creative_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  operation varchar(40) NOT NULL,
  input_snapshot jsonb NOT NULL,
  input_hash varchar(64) NOT NULL,
  billing_quote_id text,
  price jsonb,
  capability_version text,
  expires_at timestamptz NOT NULL,
  approved_at timestamptz,
  consumed_by_job_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, consumed_by_job_id)
);
--> statement-breakpoint


CREATE TABLE creative_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  operation varchar(40) NOT NULL,
  input_snapshot jsonb NOT NULL,
  input_hash varchar(64) NOT NULL,
  idempotency_key varchar(200) NOT NULL,
  request_hash varchar(64) NOT NULL,
  execution_state varchar(24) NOT NULL DEFAULT 'reservation_pending'
    CHECK (execution_state IN ('reservation_pending', 'queued', 'submitting', 'running', 'materializing', 'output_verified', 'failed_definitive', 'cancelled_confirmed', 'reconciling')),
  settlement_state varchar(24) NOT NULL DEFAULT 'reserve_pending'
    CHECK (settlement_state IN ('none', 'reserve_pending', 'reserved', 'capture_pending', 'captured', 'release_pending', 'released', 'reconciling')),
  provider_key varchar(80),
  provider_client_ref text NOT NULL,
  provider_external_id text,
  reservation_id text,
  reserve_intent_at timestamptz,
  output_quota_reservation_id text,
  output_quota_key varchar(220),
  output_quota_bytes bigint,
  output_quota_state varchar(24) NOT NULL DEFAULT 'none' CHECK (output_quota_state IN ('none', 'reserve_pending', 'reserved', 'commit_pending', 'committed', 'release_pending', 'released', 'unknown')),
  output_quota_intent_at timestamptz,
  cancellation_requested_at timestamptz,
  error_code varchar(80),
  error_detail varchar(500),
  result_manifest jsonb,
  materialization_intents jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(materialization_intents) = 'object'),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CONSTRAINT creative_jobs_quote_uq UNIQUE (workspace_id, quote_id),
  UNIQUE (workspace_id, actor_id, operation, idempotency_key),
  UNIQUE (provider_key, provider_external_id),
  FOREIGN KEY (workspace_id, quote_id) REFERENCES creative_quotes(workspace_id, id),
  CHECK ((execution_state = 'output_verified') = (result_manifest IS NOT NULL)),
  CHECK (output_quota_state = 'none' OR (output_quota_key IS NOT NULL AND output_quota_bytes IS NOT NULL AND output_quota_bytes > 0)),
  CHECK (output_quota_state NOT IN ('reserved', 'commit_pending', 'committed') OR output_quota_reservation_id IS NOT NULL)
);
--> statement-breakpoint


ALTER TABLE creative_quotes ADD CONSTRAINT creative_quotes_job_fk
  FOREIGN KEY (workspace_id, consumed_by_job_id) REFERENCES creative_jobs(workspace_id, id);
--> statement-breakpoint


ALTER TABLE creative_media ADD CONSTRAINT creative_media_source_job_fk
  FOREIGN KEY (workspace_id, source_job_id) REFERENCES creative_jobs(workspace_id, id);
--> statement-breakpoint


CREATE TABLE creative_media_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  media_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  effect_kind varchar(24) NOT NULL CHECK (effect_kind IN ('reserve', 'multipart_create', 'complete', 'delete', 'release')),
  reservation_key varchar(220) NOT NULL,
  object_key text NOT NULL,
  multipart_upload_id text,
  object_version text,
  provider_request_id varchar(200),
  command_binding_sha256 varchar(64) NOT NULL CHECK (command_binding_sha256 ~ '^[0-9a-f]{64}$'),
  outcome varchar(16) NOT NULL DEFAULT 'intent' CHECK (outcome IN ('intent', 'confirmed', 'unknown', 'deleted', 'released')),
  recovery_lease_token uuid,
  recovery_lease_until timestamptz,
  recovery_fence bigint NOT NULL DEFAULT 0 CHECK (recovery_fence >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, media_id, effect_kind),
  FOREIGN KEY (workspace_id, media_id) REFERENCES creative_media(workspace_id, id),
  CHECK (length(reservation_key) BETWEEN 16 AND 220),
  CHECK (length(object_key) > 0),
  CHECK ((recovery_lease_token IS NULL) = (recovery_lease_until IS NULL))
);
--> statement-breakpoint

CREATE INDEX creative_media_effects_recovery_idx
  ON creative_media_effects(outcome, updated_at)
  WHERE outcome IN ('intent', 'unknown');
--> statement-breakpoint


ALTER TABLE creative_personas ADD CONSTRAINT creative_personas_training_job_fk
  FOREIGN KEY (workspace_id, training_job_id) REFERENCES creative_jobs(workspace_id, id);
--> statement-breakpoint


CREATE TABLE creative_job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  event_type varchar(80) NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, job_id) REFERENCES creative_jobs(workspace_id, id)
);
--> statement-breakpoint


CREATE TABLE creative_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  job_id uuid,
  kind varchar(40) NOT NULL CHECK (kind IN ('reserve', 'dispatch', 'materialize', 'capture', 'release', 'reconcile', 'cancel', 'cleanup')),
  operation_key varchar(220) NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'done', 'dead')),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, job_id) REFERENCES creative_jobs(workspace_id, id)
);
--> statement-breakpoint


CREATE TABLE creative_distribution_retentions (
  workspace_id uuid NOT NULL,
  placement_id uuid NOT NULL,
  placement_revision integer NOT NULL CHECK (placement_revision > 0),
  media_id uuid NOT NULL,
  creative_version_id uuid NOT NULL,
  media_version integer NOT NULL CHECK (media_version > 0),
  source_job_id uuid NOT NULL,
  execution_approval_id uuid NOT NULL,
  source_revision integer NOT NULL CHECK (source_revision > 0),
  disclosure_policy_revision integer NOT NULL CHECK (disclosure_policy_revision > 0),
  mandatory_disclosures jsonb NOT NULL CHECK (jsonb_typeof(mandatory_disclosures) = 'array'),
  object_key text NOT NULL CHECK (length(object_key) > 0),
  object_version text NOT NULL CHECK (length(object_version) > 0),
  checksum_sha256 varchar(64) NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 52428800),
  content_type varchar(100) NOT NULL CHECK (content_type = 'video/mp4'),
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  PRIMARY KEY (workspace_id, placement_id, placement_revision, media_id),
  FOREIGN KEY (workspace_id, media_id) REFERENCES creative_media(workspace_id, id),
  FOREIGN KEY (workspace_id, creative_version_id) REFERENCES creative_variants(workspace_id, id),
  FOREIGN KEY (workspace_id, source_job_id) REFERENCES creative_jobs(workspace_id, id),
  FOREIGN KEY (workspace_id, execution_approval_id) REFERENCES creative_quotes(workspace_id, id)
);
--> statement-breakpoint


CREATE INDEX creative_distribution_retentions_media_active_idx
  ON creative_distribution_retentions(workspace_id, media_id) WHERE released_at IS NULL;
--> statement-breakpoint

CREATE INDEX creative_distribution_retentions_placement_active_idx
  ON creative_distribution_retentions(workspace_id, placement_id, placement_revision) WHERE released_at IS NULL;
--> statement-breakpoint


CREATE TABLE creative_provider_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_key varchar(80) NOT NULL,
  event_id varchar(200) NOT NULL,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  event_type varchar(80) NOT NULL,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_key, event_id),
  FOREIGN KEY (workspace_id, job_id) REFERENCES creative_jobs(workspace_id, id)
);
--> statement-breakpoint


CREATE INDEX creative_creatives_workspace_created_idx ON creative_creatives(workspace_id, created_at DESC, id DESC);
--> statement-breakpoint

CREATE INDEX creative_variants_workspace_created_idx ON creative_variants(workspace_id, created_at DESC, id DESC);
--> statement-breakpoint

CREATE INDEX creative_media_workspace_status_idx ON creative_media(workspace_id, status, created_at DESC, id DESC);
--> statement-breakpoint

CREATE INDEX creative_media_recovery_idx ON creative_media(upload_state, quota_state, updated_at) WHERE upload_state <> 'complete';
--> statement-breakpoint

CREATE INDEX creative_media_expiry_idx ON creative_media(expires_at) WHERE upload_state <> 'complete';
--> statement-breakpoint

CREATE INDEX creative_sets_workspace_created_idx ON creative_sets(workspace_id, created_at DESC, id DESC);
--> statement-breakpoint

CREATE INDEX creative_personas_workspace_created_idx ON creative_personas(workspace_id, created_at DESC, id DESC);
--> statement-breakpoint

CREATE INDEX creative_jobs_due_idx ON creative_jobs(execution_state, next_attempt_at) WHERE execution_state NOT IN ('output_verified', 'failed_definitive', 'cancelled_confirmed');
--> statement-breakpoint

CREATE INDEX creative_outbox_due_idx ON creative_outbox(status, next_attempt_at) WHERE status IN ('pending', 'leased');
--> statement-breakpoint

CREATE INDEX creative_outbox_job_idx ON creative_outbox(workspace_id, job_id, kind);
--> statement-breakpoint
-- Reconciled from 0007_publishing.sql; historical fixture kept unchanged.
CREATE TABLE IF NOT EXISTS publishing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('tiktok','instagram','youtube','linkedin')),
  provider_subject text NOT NULL,
  display_name text NOT NULL,
  handle text,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected','reconnect_required','disabled')),
  granted_scopes text[] NOT NULL DEFAULT '{}',
  mode_capabilities jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(mode_capabilities)='object'),
  credential_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id),
  UNIQUE (workspace_id,provider,provider_subject)
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS publishing_accounts_workspace_idx ON publishing_accounts(workspace_id,provider,status);
--> statement-breakpoint


-- Generic opaque credential vault shared by Publishing and approved consumers.
-- subject_ref is an opaque domain-owned binding; it intentionally has no FK to
-- publishing_accounts so adjacent domains do not depend on social accounts.
CREATE TABLE IF NOT EXISTS publishing_credential_vault (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 64 AND provider !~ '[^A-Za-z0-9._-]'),
  purpose text NOT NULL CHECK (purpose IN ('publishing','advertising','performance')),
  subject_ref text NOT NULL CHECK (length(subject_ref) BETWEEN 1 AND 256 AND subject_ref !~ '[^A-Za-z0-9._:-]'),
  key_id text NOT NULL CHECK (length(key_id) BETWEEN 1 AND 64 AND key_id !~ '[^A-Za-z0-9._-]'),
  payload_version integer NOT NULL DEFAULT 1 CHECK (payload_version = 1),
  sealed_payload bytea NOT NULL CHECK (octet_length(sealed_payload) BETWEEN 29 AND 65536),
  expires_at timestamptz,
  revoked_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id)
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS publishing_credential_vault_binding_idx ON publishing_credential_vault(workspace_id,provider,purpose,subject_ref,revoked_at);
--> statement-breakpoint

ALTER TABLE publishing_accounts DROP CONSTRAINT IF EXISTS publishing_accounts_credential_fk;
--> statement-breakpoint

ALTER TABLE publishing_accounts ADD CONSTRAINT publishing_accounts_credential_fk FOREIGN KEY (workspace_id,credential_id) REFERENCES publishing_credential_vault(workspace_id,id) DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint


CREATE TABLE IF NOT EXISTS publishing_policies (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('tiktok_direct','tiktok_inbox','instagram_reels','youtube_shorts','linkedin_video')),
  automation_enabled boolean NOT NULL DEFAULT false,
  daily_limit integer NOT NULL DEFAULT 1 CHECK (daily_limit BETWEEN 1 AND 10),
  time_zone text NOT NULL DEFAULT 'UTC',
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,account_id,mode),
  FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE CASCADE
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_label_defaults (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL,
  label text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,provider,label)
);
--> statement-breakpoint


CREATE TABLE IF NOT EXISTS publishing_placements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  request_key uuid NOT NULL,
  request_digest text NOT NULL,
  draft_payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(draft_payload)='object'),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','scheduled','dispatching','processing','awaiting_user_action','published','blocked','failed','outcome_unknown','cancelled')),
  current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0),
  approved_digest text,
  automation_requested boolean NOT NULL DEFAULT false,
  reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id),
  UNIQUE (workspace_id,request_key)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_placement_snapshots (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  revision integer NOT NULL,
  creative_version_id uuid NOT NULL,
  media_id uuid NOT NULL,
  media_sha256 text NOT NULL CHECK (media_sha256 ~ '^[0-9a-fA-F]{64}$'),
  media_bytes bigint NOT NULL CHECK (media_bytes > 0),
  media_content_type text NOT NULL,
  account_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('tiktok_direct','tiktok_inbox','instagram_reels','youtube_shorts','linkedin_video')),
  caption text NOT NULL CHECK (length(caption) <= 5000),
  audience text NOT NULL CHECK (audience IN ('public','private','unknown','inbox_user_choice')),
  disclosures jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(disclosures)='array'),
  disclosure_policy_revision integer NOT NULL CHECK (disclosure_policy_revision > 0),
  source_revision integer NOT NULL CHECK (source_revision > 0),
  provider_options jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(provider_options)='object'),
  scheduled_at timestamptz NOT NULL,
  time_zone text NOT NULL,
  chosen_offset text NOT NULL,
  snapshot_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id,revision),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_reviews (
  workspace_id uuid NOT NULL,
  placement_id uuid NOT NULL,
  revision integer NOT NULL,
  reviewer_id uuid NOT NULL REFERENCES users(id),
  approved_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id,revision),
  FOREIGN KEY (workspace_id,placement_id,revision) REFERENCES publishing_placement_snapshots(workspace_id,placement_id,revision)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_commands (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  command_key uuid NOT NULL,
  command_digest text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,command_key)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  initiator_user_id uuid NOT NULL REFERENCES users(id),
  job_kind text NOT NULL DEFAULT 'publish' CHECK (job_kind IN ('publish','reconcile','settlement','oauth_maintenance')),
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','leased','waiting','complete','attention')),
  reason text,
  not_before timestamptz NOT NULL,
  lease_until timestamptz,
  fence bigint NOT NULL DEFAULT 0,
  effect_started_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id) ON DELETE CASCADE
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS publishing_jobs_claim_idx ON publishing_jobs(status,not_before);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  phase text NOT NULL,
  status text NOT NULL CHECK (status IN ('started','acknowledged','unknown','failed','complete')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id) ON DELETE CASCADE,
  UNIQUE (workspace_id,operation_key,phase)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_operation_headers (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  operation_key uuid NOT NULL,
  placement_id uuid NOT NULL,
  binding_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,operation_key),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_operation_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  observation_digest text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('processing','inbox','public','private','unknown')),
  external_id text,
  provider_observed_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,operation_key,observation_digest),
  UNIQUE (workspace_id,operation_key,id),
  FOREIGN KEY (workspace_id,operation_key) REFERENCES publishing_operation_headers(workspace_id,operation_key)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_operation_current (
  workspace_id uuid NOT NULL,
  operation_key uuid NOT NULL,
  observation_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,operation_key),
  FOREIGN KEY (workspace_id,operation_key,observation_id) REFERENCES publishing_operation_observations(workspace_id,operation_key,id)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_evidence_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES publishing_jobs(id),
  fence bigint NOT NULL,
  evidence_digest text NOT NULL,
  redacted_evidence jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,job_id,fence,evidence_digest)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_allowance_days (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  mode text NOT NULL,
  day_key date NOT NULL,
  time_zone text NOT NULL,
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  unknown integer NOT NULL DEFAULT 0 CHECK (unknown >= 0),
  consumed integer NOT NULL DEFAULT 0 CHECK (consumed >= 0),
  PRIMARY KEY (workspace_id,account_id,mode,day_key),
  FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_allowance_reservations (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  account_id uuid NOT NULL,
  mode text NOT NULL,
  day_key date NOT NULL,
  state text NOT NULL CHECK (state IN ('reserved','unknown','consumed','released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_settlements (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  placement_id uuid NOT NULL,
  provider_operation_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('reserved','capture_pending','captured','release_pending','released','unknown')),
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,placement_id),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_connections_oauth (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  provider text NOT NULL,
  state_hash text NOT NULL UNIQUE,
  status text NOT NULL CHECK (status IN ('pending','exchanging','exchange_unknown','selecting','complete','abandoned','attention')),
  lease_until timestamptz,
  candidate_metadata jsonb,
  reservation_key uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_feed_heads (
  workspace_id uuid PRIMARY KEY REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  next_sequence bigint NOT NULL DEFAULT 1,
  oldest_sequence bigint NOT NULL DEFAULT 1
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_feed_events (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  sequence bigint NOT NULL,
  placement_id uuid NOT NULL,
  observation_id uuid,
  state text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,sequence),
  FOREIGN KEY (workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS publishing_platform_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES users(id),
  platform text NOT NULL CHECK (platform IN ('tiktok','instagram','youtube','linkedin','other')),
  details text NOT NULL CHECK (length(details) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id)
);
--> statement-breakpoint
-- Reconciled from 0008_advertising.sql; historical fixture kept unchanged.
-- Paid advertising domain. Identity owns workspace/actor identity tables and
-- shared journal registration; this migration uses their canonical UUID keys.
CREATE TABLE advertising_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  provider_connection_subject varchar(255) NOT NULL,
  secret_ref text,
  state varchar(32) NOT NULL CHECK (state IN ('connecting','connected','expired','error','disconnected')),
  connection_revision bigint NOT NULL DEFAULT 1 CHECK (connection_revision > 0),
  last_verified_at timestamptz,
  revoked_at timestamptz,
  safe_error varchar(200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (provider, provider_connection_subject)
);
--> statement-breakpoint

CREATE INDEX advertising_connections_workspace_idx ON advertising_connections (workspace_id, state);
--> statement-breakpoint


CREATE TABLE advertising_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  external_account_id varchar(128) NOT NULL,
  name varchar(255) NOT NULL,
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  minor_unit_exponent integer NOT NULL CHECK (minor_unit_exponent BETWEEN 0 AND 4),
  provider_timezone varchar(128) NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  state varchar(32) NOT NULL CHECK (state IN ('connected','expired','error','disconnected')),
  account_revision bigint NOT NULL DEFAULT 1 CHECK (account_revision > 0),
  verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (provider, external_account_id),
  UNIQUE (workspace_id, connection_id, external_account_id),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES advertising_connections (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_accounts_workspace_idx ON advertising_accounts (workspace_id, state);
--> statement-breakpoint


CREATE TABLE advertising_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  account_id uuid,
  planning_reference uuid,
  planning_version varchar(128),
  name varchar(120) NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  objective varchar(80),
  lifecycle varchar(32) NOT NULL DEFAULT 'draft' CHECK (lifecycle IN ('draft','submitting','reconciliation_required','accepted','rejected','archived')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  budget_mode varchar(16) CHECK (budget_mode IN ('daily','lifetime')),
  amount_minor bigint CHECK (amount_minor BETWEEN 1 AND 999999999999),
  currency varchar(3),
  starts_at timestamptz,
  ends_at timestamptz,
  display_timezone varchar(128),
  accepted_operation_id uuid,
  activation_state varchar(32) NOT NULL DEFAULT 'not_requested' CHECK (activation_state IN ('not_requested','submitting','reconciliation_required','accepted','failed_no_effect')),
  accepted_activation_operation_id uuid,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK ((activation_state IN ('not_requested','failed_no_effect') AND accepted_activation_operation_id IS NULL) OR activation_state IN ('submitting','reconciliation_required') OR accepted_activation_operation_id IS NOT NULL),
  CHECK ((budget_mode IS NULL AND amount_minor IS NULL AND currency IS NULL) OR (budget_mode IS NOT NULL AND amount_minor IS NOT NULL AND currency IS NOT NULL)),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  CHECK ((lifecycle IN ('draft','archived') AND account_id IS NULL) OR lifecycle IN ('draft','archived') OR account_id IS NOT NULL),
  FOREIGN KEY (workspace_id, account_id) REFERENCES advertising_accounts (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_campaigns_workspace_lifecycle_idx ON advertising_campaigns (workspace_id, lifecycle, updated_at DESC, id);
--> statement-breakpoint


CREATE TABLE advertising_ad_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  name varchar(120) NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  targeting jsonb NOT NULL DEFAULT '{}'::jsonb,
  placements jsonb NOT NULL DEFAULT '{}'::jsonb,
  starts_at timestamptz,
  ends_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, campaign_id, id),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  CHECK (octet_length(targeting::text) <= 32768 AND octet_length(placements::text) <= 32768),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_ad_sets_workspace_campaign_idx ON advertising_ad_sets (workspace_id, campaign_id, id);
--> statement-breakpoint


CREATE TABLE advertising_ads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  ad_set_id uuid NOT NULL,
  name varchar(120) NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  creative_reference uuid,
  creative_version varchar(128),
  provider_image_hash varchar(255),
  page_id varchar(128),
  message text CHECK (message IS NULL OR length(message) <= 10000),
  destination_url varchar(2048),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, campaign_id, ad_set_id, id),
  CHECK (destination_url IS NULL OR destination_url ~ '^https://[^[:space:]]+$'),
  FOREIGN KEY (workspace_id, campaign_id, ad_set_id) REFERENCES advertising_ad_sets (workspace_id, campaign_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_ads_workspace_campaign_set_idx ON advertising_ads (workspace_id, campaign_id, ad_set_id, id);
--> statement-breakpoint


CREATE TABLE advertising_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  kind varchar(24) NOT NULL DEFAULT 'create_paused' CHECK (kind IN ('create_paused','activate')),
  creation_operation_id uuid,
  actor_id uuid NOT NULL,
  campaign_revision bigint NOT NULL CHECK (campaign_revision > 0),
  canonical_snapshot jsonb NOT NULL,
  snapshot_hash varchar(64) NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  dependency_versions jsonb NOT NULL,
  provider_inventory jsonb,
  provider_fingerprint varchar(64),
  provider_observed_at timestamptz,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, campaign_id, id),
  CHECK ((kind = 'activate' AND creation_operation_id IS NOT NULL AND provider_inventory IS NOT NULL AND provider_fingerprint ~ '^[a-f0-9]{64}$' AND provider_observed_at IS NOT NULL) OR kind = 'create_paused'),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_reviews_workspace_campaign_idx ON advertising_reviews (workspace_id, campaign_id, expires_at DESC);
--> statement-breakpoint


CREATE TABLE advertising_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  review_id uuid NOT NULL,
  kind varchar(24) NOT NULL DEFAULT 'create_paused' CHECK (kind IN ('create_paused','activate')),
  creation_operation_id uuid,
  actor_id uuid NOT NULL,
  request_key varchar(128) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL,
  snapshot_hash varchar(64) NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  account_revision bigint NOT NULL CHECK (account_revision > 0),
  connection_revision bigint NOT NULL CHECK (connection_revision > 0),
  state varchar(40) NOT NULL CHECK (state IN ('queued','running','reconciliation_required','accepted','rejected','manual_resolution_required')),
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  lease_owner varchar(128),
  lease_expires_at timestamptz,
  dispatch_started_at timestamptz,
  outcome jsonb,
  safe_error varchar(300),
  accepted_at timestamptz,
  next_reconcile_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, actor_id, request_key),
  UNIQUE (workspace_id, review_id),
  UNIQUE (workspace_id, campaign_id, id),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, campaign_id, review_id) REFERENCES advertising_reviews (workspace_id, campaign_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

ALTER TABLE advertising_reviews ADD CONSTRAINT advertising_reviews_creation_operation_fk FOREIGN KEY (workspace_id, campaign_id, creation_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE advertising_operations ADD CONSTRAINT advertising_operations_creation_operation_fk FOREIGN KEY (workspace_id, campaign_id, creation_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
--> statement-breakpoint

CREATE INDEX advertising_operations_workspace_claim_idx ON advertising_operations (workspace_id, state, next_reconcile_at, created_at, id);
--> statement-breakpoint

CREATE UNIQUE INDEX advertising_operations_one_activation_per_campaign_uq ON advertising_operations (workspace_id, campaign_id) WHERE kind = 'activate' AND state IN ('queued','running','reconciliation_required','manual_resolution_required','accepted');
--> statement-breakpoint


CREATE TABLE advertising_operation_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal >= 0),
  kind varchar(40) NOT NULL,
  stable_provider_key varchar(255) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  request jsonb NOT NULL,
  state varchar(20) NOT NULL CHECK (state IN ('prepared','dispatching','confirmed','rejected','unknown')),
  provider_id varchar(255),
  parent_provider_id varchar(255),
  safe_evidence jsonb,
  dispatched_at timestamptz,
  fence bigint NOT NULL CHECK (fence > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, operation_id, ordinal),
  FOREIGN KEY (workspace_id, operation_id) REFERENCES advertising_operations (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_operation_steps_workspace_operation_idx ON advertising_operation_steps (workspace_id, operation_id, ordinal);
--> statement-breakpoint


CREATE TABLE advertising_remote_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  local_kind varchar(32) NOT NULL CHECK (local_kind IN ('campaign','ad_set','ad_creative','ad')),
  local_id uuid NOT NULL,
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  external_id varchar(255) NOT NULL,
  parent_external_id varchar(255),
  delivery_status varchar(40),
  status_observed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, account_id, external_id),
  FOREIGN KEY (workspace_id, account_id) REFERENCES advertising_accounts (workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, operation_id) REFERENCES advertising_operations (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_remote_objects_workspace_account_idx ON advertising_remote_objects (workspace_id, account_id, local_kind, local_id);
--> statement-breakpoint


CREATE TABLE advertising_oauth_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  initiating_session_hash varchar(64) NOT NULL CHECK (initiating_session_hash ~ '^[a-f0-9]{64}$'),
  state_hash varchar(64) NOT NULL UNIQUE CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  flow_mode varchar(32) NOT NULL CHECK (flow_mode = 'confidential_code'),
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  redirect_key varchar(64) NOT NULL,
  redirect_uri varchar(2048) NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_status varchar(32),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX advertising_oauth_states_workspace_expires_idx ON advertising_oauth_states (workspace_id, expires_at);
--> statement-breakpoint


CREATE TABLE advertising_account_selections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  initiating_session_hash varchar(64) NOT NULL CHECK (initiating_session_hash ~ '^[a-f0-9]{64}$'),
  selection_hash varchar(64) NOT NULL UNIQUE CHECK (selection_hash ~ '^[a-f0-9]{64}$'),
  provider varchar(32) NOT NULL CHECK (provider = 'meta'),
  external_account_id varchar(128) NOT NULL,
  name varchar(255) NOT NULL,
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  minor_unit_exponent integer NOT NULL CHECK (minor_unit_exponent BETWEEN 0 AND 4),
  provider_timezone varchar(128) NOT NULL,
  account_status integer NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, connection_id) REFERENCES advertising_connections (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_account_selections_workspace_expiry_idx ON advertising_account_selections (workspace_id, expires_at);
--> statement-breakpoint


CREATE TABLE advertising_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id uuid,
  operation_id uuid,
  campaign_id uuid,
  event_type varchar(80) NOT NULL,
  revision bigint,
  fence bigint,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, operation_id) REFERENCES advertising_operations (workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES advertising_campaigns (workspace_id, id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX advertising_audit_events_workspace_created_idx ON advertising_audit_events (workspace_id, created_at DESC, id);
--> statement-breakpoint


-- Keep immutable operational evidence append-only for the application role.
CREATE FUNCTION advertising_reject_evidence_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'advertising operational evidence is immutable';
END;
$$;
--> statement-breakpoint

CREATE TRIGGER advertising_audit_events_immutable BEFORE UPDATE OR DELETE ON advertising_audit_events FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();
--> statement-breakpoint

CREATE TRIGGER advertising_reviews_snapshot_immutable BEFORE UPDATE OF canonical_snapshot, snapshot_hash, dependency_versions, campaign_revision ON advertising_reviews FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();
--> statement-breakpoint

CREATE TRIGGER advertising_operations_snapshot_immutable BEFORE UPDATE OF snapshot, snapshot_hash, request_key, request_hash, review_id ON advertising_operations FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();
--> statement-breakpoint

CREATE TRIGGER advertising_operation_steps_request_immutable BEFORE UPDATE OF request, request_hash, stable_provider_key, ordinal, kind ON advertising_operation_steps FOR EACH ROW EXECUTE FUNCTION advertising_reject_evidence_mutation();
--> statement-breakpoint


ALTER TABLE advertising_campaigns ADD CONSTRAINT advertising_campaign_accepted_operation_fk FOREIGN KEY (workspace_id, id, accepted_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE advertising_campaigns ADD CONSTRAINT advertising_campaign_accepted_activation_operation_fk FOREIGN KEY (workspace_id, id, accepted_activation_operation_id) REFERENCES advertising_operations (workspace_id, campaign_id, id) ON DELETE RESTRICT;
--> statement-breakpoint

ALTER TABLE advertising_operations ADD CONSTRAINT advertising_operations_activation_requires_parent_check CHECK (kind <> 'activate' OR creation_operation_id IS NOT NULL);
--> statement-breakpoint

CREATE UNIQUE INDEX advertising_campaigns_one_activation_operation_uq ON advertising_campaigns (workspace_id, accepted_activation_operation_id) WHERE accepted_activation_operation_id IS NOT NULL;
--> statement-breakpoint
-- Reconciled from 0009_performance.sql; historical fixture kept unchanged.
-- gen_random_uuid() is built into PostgreSQL 13 and later.
--> statement-breakpoint


CREATE TABLE performance_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  source_key varchar(200) NOT NULL, provider varchar(32) NOT NULL,
  upstream_account_id uuid, token_namespace_id uuid, fetch_generation bigint NOT NULL DEFAULT 0,
  state varchar(24) NOT NULL DEFAULT 'unavailable',
  metric_definition_version varchar(100), capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,source_key),
  CHECK (state IN ('active','unavailable','disabled','failed'))
);
--> statement-breakpoint

CREATE INDEX performance_sources_workspace_state_idx ON performance_sources(workspace_id,state);
--> statement-breakpoint


CREATE TABLE performance_attribution_consent (
  workspace_id uuid PRIMARY KEY, enabled boolean NOT NULL DEFAULT false,
  generation bigint NOT NULL DEFAULT 0, changed_by varchar(200),
  changed_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE performance_consent_jobs (
  workspace_id uuid NOT NULL, generation bigint NOT NULL, job_kind varchar(24) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  fence bigint NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,generation,job_kind),
  CHECK(job_kind IN ('erase_linkage','recompute_attribution')),
  CHECK(status IN ('queued','running','done','blocked'))
);
--> statement-breakpoint

CREATE INDEX performance_consent_jobs_pending_idx ON performance_consent_jobs(status,next_attempt_at);
--> statement-breakpoint

CREATE TABLE performance_retention_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  initiator_user_id varchar(200) NOT NULL, run_date date NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  fence bigint NOT NULL DEFAULT 0, lease_until timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,run_date),
  CHECK(status IN ('queued','running','done','blocked'))
);
--> statement-breakpoint

CREATE INDEX performance_retention_jobs_pending_idx ON performance_retention_jobs(status,next_attempt_at,lease_until);
--> statement-breakpoint


CREATE TABLE performance_metric_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  logical_key varchar(300) NOT NULL, revision_key varchar(200) NOT NULL,
  revision_order bigint NOT NULL, payload_hash char(64) NOT NULL,
  metric varchar(80) NOT NULL, definition_version varchar(100) NOT NULL,
  interval_start timestamptz NOT NULL, interval_end timestamptz NOT NULL,
  observation_kind varchar(16) NOT NULL, counter_epoch varchar(100), value bigint, amount_minor bigint, currency char(3),
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb, provider_as_of timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,source_id,logical_key,revision_key),
  CHECK (interval_end > interval_start), CHECK (observation_kind IN ('interval','cumulative')),
  CHECK (value IS NULL OR value >= 0), CHECK ((amount_minor IS NULL) = (currency IS NULL))
);
--> statement-breakpoint

CREATE INDEX performance_metric_revisions_query_idx ON performance_metric_revisions(workspace_id,source_id,metric,interval_start,interval_end);
--> statement-breakpoint


CREATE TABLE performance_metric_heads (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, logical_key varchar(300) NOT NULL,
  revision_id uuid NOT NULL, revision_order bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,logical_key),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,revision_id) REFERENCES performance_metric_revisions(workspace_id,id)
);
--> statement-breakpoint


CREATE TABLE performance_coverage_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  metric varchar(80) NOT NULL, definition_version varchar(100) NOT NULL,
  dimensions_hash char(64) NOT NULL, interval_start timestamptz NOT NULL, interval_end timestamptz NOT NULL,
  revision_epoch bigint NOT NULL, verified_at timestamptz NOT NULL, complete boolean NOT NULL,
  baseline_available boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id), CHECK(interval_end > interval_start)
);
--> statement-breakpoint

CREATE INDEX performance_coverage_query_idx ON performance_coverage_segments(workspace_id,source_id,metric,interval_start,interval_end,verified_at);
--> statement-breakpoint


CREATE TABLE performance_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  request_key varchar(200) NOT NULL, initiator_user_id varchar(200) NOT NULL, range_start timestamptz NOT NULL, range_end timestamptz NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'queued', attempt integer NOT NULL DEFAULT 0,
  lease_fence bigint NOT NULL DEFAULT 0, fetch_generation bigint NOT NULL DEFAULT 0,
  lease_until timestamptz, next_attempt_at timestamptz,
  cursor jsonb, sanitized_error varchar(80), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,source_id,request_key),
  CHECK(status IN ('queued','running','succeeded','partial','failed','unavailable')),
  CHECK(range_end > range_start)
);
--> statement-breakpoint

CREATE INDEX performance_sync_pending_idx ON performance_sync_runs(workspace_id,status,next_attempt_at,lease_until);
--> statement-breakpoint

CREATE UNIQUE INDEX performance_sync_active_range_unique ON performance_sync_runs(workspace_id,source_id,range_start,range_end) WHERE status IN ('queued','running');
--> statement-breakpoint

CREATE TABLE performance_sync_coverage_staging (
  workspace_id uuid NOT NULL, run_id uuid NOT NULL, source_id uuid NOT NULL,
  metric varchar(80) NOT NULL, definition_version varchar(100) NOT NULL, dimensions_hash char(64) NOT NULL,
  interval_start timestamptz NOT NULL, interval_end timestamptz NOT NULL, complete boolean NOT NULL,
  baseline_available boolean NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(),received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end),
  FOREIGN KEY(workspace_id,run_id) REFERENCES performance_sync_runs(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE
);
--> statement-breakpoint


CREATE TABLE performance_conversion_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  source_event_id varchar(200) NOT NULL, revision bigint NOT NULL, payload_hash char(64) NOT NULL,
  conversion_type varchar(16) NOT NULL, occurred_at timestamptz NOT NULL,
  token_hash char(64), token_namespace_id uuid, amount_minor bigint, currency char(3),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,source_id,source_event_id,revision),
  CHECK(conversion_type IN ('signup','purchase')),
  CHECK((amount_minor IS NULL) = (currency IS NULL))
);
--> statement-breakpoint

CREATE INDEX performance_conversion_time_idx ON performance_conversion_revisions(workspace_id,occurred_at,source_id);
--> statement-breakpoint


CREATE TABLE performance_conversion_heads (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, source_event_id varchar(200) NOT NULL,
  revision_id uuid NOT NULL, revision bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,revision_id) REFERENCES performance_conversion_revisions(workspace_id,id)
);
--> statement-breakpoint


CREATE TABLE performance_conversion_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  source_event_id varchar(200) NOT NULL, conversion_source_event_id varchar(200) NOT NULL,
  revision bigint NOT NULL, payload_hash char(64) NOT NULL,
  conversion_revision_id uuid NOT NULL, amount_minor bigint NOT NULL, currency char(3) NOT NULL,
  reason varchar(32) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id,conversion_source_event_id) REFERENCES performance_conversion_heads(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,conversion_revision_id) REFERENCES performance_conversion_revisions(workspace_id,id),
  UNIQUE(workspace_id,source_id,source_event_id,revision), UNIQUE(workspace_id,id),
  CHECK(reason IN ('refund','correction','chargeback'))
);
--> statement-breakpoint


CREATE TABLE performance_token_history_epochs (
  workspace_id uuid NOT NULL, namespace_id uuid NOT NULL, token_hash char(64) NOT NULL,
  epoch bigint NOT NULL DEFAULT 0, consent_generation bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,namespace_id,token_hash)
);
--> statement-breakpoint

CREATE TABLE performance_touchpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  source_event_id varchar(200) NOT NULL, revision bigint NOT NULL, payload_hash char(64) NOT NULL,
  namespace_id uuid NOT NULL, token_hash char(64) NOT NULL,
  placement_id uuid NOT NULL, clicked_at timestamptz NOT NULL, consent_generation bigint NOT NULL,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,source_id,source_event_id)
);
--> statement-breakpoint

CREATE INDEX performance_touchpoint_lookup_idx ON performance_touchpoints(workspace_id,namespace_id,token_hash,clicked_at DESC,id);
--> statement-breakpoint

CREATE TABLE performance_history_coverage (
  workspace_id uuid NOT NULL, namespace_id uuid NOT NULL, token_hash char(64) NOT NULL,
  interval_start timestamptz NOT NULL, interval_end timestamptz NOT NULL,
  closed_through timestamptz NOT NULL, complete boolean NOT NULL, purged_gap boolean NOT NULL DEFAULT false,
  verified_at timestamptz NOT NULL, epoch bigint NOT NULL,
  PRIMARY KEY(workspace_id,namespace_id,token_hash,interval_start,interval_end),
  FOREIGN KEY(workspace_id,namespace_id,token_hash) REFERENCES performance_token_history_epochs(workspace_id,namespace_id,token_hash)
);
--> statement-breakpoint


CREATE TABLE performance_attribution_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  source_event_id varchar(200) NOT NULL, conversion_revision_id uuid NOT NULL, model_version varchar(40) NOT NULL,
  calculation_version bigint NOT NULL, history_epoch bigint NOT NULL, consent_generation bigint NOT NULL,
  input_hash char(64) NOT NULL, touchpoint_id uuid, state varchar(24) NOT NULL,
  calculated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id,source_event_id) REFERENCES performance_conversion_heads(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,conversion_revision_id) REFERENCES performance_conversion_revisions(workspace_id,id),
  FOREIGN KEY(workspace_id,touchpoint_id) REFERENCES performance_touchpoints(workspace_id,id),
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,source_id,source_event_id,calculation_version),
  CHECK(state IN ('attributed','unattributed','unknown_history','disabled'))
);
--> statement-breakpoint

CREATE TABLE performance_attribution_heads (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, source_event_id varchar(200) NOT NULL,
  result_id uuid NOT NULL, calculation_version bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,source_id,source_event_id) REFERENCES performance_conversion_heads(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,result_id) REFERENCES performance_attribution_results(workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE performance_attribution_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, namespace_id uuid,
  initiator_user_id varchar(200) NOT NULL, token_hash char(64), source_id uuid NOT NULL, source_event_id varchar(200) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  fence bigint NOT NULL DEFAULT 0, lease_until timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,source_id,source_event_id) REFERENCES performance_conversion_heads(workspace_id,source_id,source_event_id),
  CHECK(state IN ('queued','running','done','blocked'))
);
--> statement-breakpoint

CREATE INDEX performance_attribution_jobs_pending_idx ON performance_attribution_jobs(workspace_id,state,next_attempt_at);
--> statement-breakpoint


CREATE TABLE performance_learnings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  canonical_query jsonb NOT NULL, policy_version varchar(40) NOT NULL,
  evidence_revision_ids uuid[] NOT NULL DEFAULT '{}', evidence_hash char(64) NOT NULL,
  numerator bigint, denominator bigint, status varchar(16) NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(), evidence_epoch bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id), CHECK(status IN ('ready','insufficient','stale')),
  CHECK(numerator IS NULL OR numerator >= 0), CHECK(denominator IS NULL OR denominator >= 0)
);
--> statement-breakpoint

CREATE INDEX performance_learnings_recent_idx ON performance_learnings(workspace_id,computed_at DESC,status);
--> statement-breakpoint

CREATE TABLE performance_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, learning_id uuid NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'proposed', version integer NOT NULL DEFAULT 1,
  actor_id varchar(200) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id), FOREIGN KEY(workspace_id,learning_id) REFERENCES performance_learnings(workspace_id,id),
  CHECK(state IN ('proposed','accepted','dismissed','handed_off','blocked'))
);
--> statement-breakpoint

CREATE INDEX performance_decisions_recent_idx ON performance_decisions(workspace_id,updated_at DESC,state);
--> statement-breakpoint

CREATE TABLE performance_handoff_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, decision_id uuid NOT NULL,
  request_key varchar(200) NOT NULL, payload jsonb NOT NULL, evidence_hash char(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'queued', authorization_version bigint NOT NULL,
  acknowledgment_id varchar(200), attempts integer NOT NULL DEFAULT 0, lease_until timestamptz,
  sanitized_error varchar(80), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,request_key), UNIQUE(workspace_id,decision_id),
  FOREIGN KEY(workspace_id,decision_id) REFERENCES performance_decisions(workspace_id,id),
  CHECK(status IN ('queued','running','acknowledged','blocked'))
);
--> statement-breakpoint

CREATE INDEX performance_handoff_pending_idx ON performance_handoff_outbox(workspace_id,status,lease_until);
--> statement-breakpoint

CREATE TABLE performance_request_keys (
  workspace_id uuid NOT NULL, actor_id varchar(200) NOT NULL, operation varchar(80) NOT NULL,
  idempotency_key varchar(200) NOT NULL, payload_hash char(64) NOT NULL,
  result jsonb, status varchar(16) NOT NULL DEFAULT 'pending', expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,actor_id,operation,idempotency_key),
  CHECK(status IN ('pending','committed','failed'))
);
--> statement-breakpoint

CREATE TABLE performance_source_import_nonces (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, nonce varchar(128) NOT NULL,
  operation varchar(24) NOT NULL, request_hash char(64) NOT NULL,
  idempotency_key varchar(200) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,nonce),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  CHECK(operation IN ('conversions','touchpoints','adjustments'))
);
--> statement-breakpoint

CREATE INDEX performance_source_import_nonces_created_idx ON performance_source_import_nonces(workspace_id,created_at);
--> statement-breakpoint
-- Reconciled from 0010_billing.sql; historical fixture kept unchanged.
-- Slowlane billing migration. No catalog prices, balances, or provider state are seeded.
CREATE TABLE billing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_actor_id text NOT NULL,
  state varchar(24) NOT NULL DEFAULT 'active', financial_hold boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE billing_workspace_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text NOT NULL, ownership_version text NOT NULL, state varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE UNIQUE INDEX billing_workspace_active_unique ON billing_workspace_links(workspace_id) WHERE state='active';
--> statement-breakpoint

CREATE UNIQUE INDEX billing_link_scope_unique ON billing_workspace_links(account_id,workspace_id,id);
--> statement-breakpoint

CREATE TABLE billing_catalog_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), version varchar(80) NOT NULL UNIQUE,
  snapshot jsonb NOT NULL, source_hash varchar(128) NOT NULL, approved_by text, approved_at timestamptz,
  enabled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE billing_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  provider varchar(32) NOT NULL, provider_customer_id text, provider_subscription_id text,
  status varchar(32) NOT NULL, catalog_version varchar(80) NOT NULL, plan_key varchar(80) NOT NULL DEFAULT '', paid_period_start timestamptz,
  paid_period_end timestamptz, cancel_at_end boolean NOT NULL DEFAULT false, provider_revision text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE UNIQUE INDEX billing_subscription_provider_id_unique ON billing_subscriptions(provider,provider_subscription_id) WHERE provider_subscription_id IS NOT NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX billing_subscription_one_live_account ON billing_subscriptions(account_id) WHERE status IN ('pending','active','past_due','cancel_at_end','unknown');
--> statement-breakpoint

CREATE TABLE billing_subscription_grant_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES billing_subscriptions(id),
  account_id uuid NOT NULL REFERENCES billing_accounts(id),
  provider_invoice_id text NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  grant_start timestamptz NOT NULL,
  units bigint NOT NULL CHECK(units>0),
  expires_at timestamptz,
  source_hash varchar(128) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','issued')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(subscription_id,grant_start),
  CHECK(period_start<period_end AND grant_start>=period_start AND grant_start<period_end)
);
--> statement-breakpoint

CREATE INDEX billing_subscription_grants_due_idx ON billing_subscription_grant_schedules(grant_start) WHERE state='pending';
--> statement-breakpoint

CREATE TABLE billing_provider_reconciliation_leases (
  provider varchar(24) NOT NULL,
  resource_id text NOT NULL,
  lease_token uuid NOT NULL,
  lease_until timestamptz NOT NULL,
  PRIMARY KEY(provider,resource_id)
);
--> statement-breakpoint

CREATE TABLE billing_checkout_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text NOT NULL, actor_id text NOT NULL, target_key varchar(80) NOT NULL, catalog_version varchar(80) NOT NULL,
  idempotency_key varchar(128) NOT NULL, state varchar(24) NOT NULL, provider_session_id text, checkout_url text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id,idempotency_key)
);
--> statement-breakpoint

CREATE UNIQUE INDEX billing_checkout_unresolved_account_unique ON billing_checkout_intents(account_id) WHERE state IN ('pending','creating','open','unknown');
--> statement-breakpoint

CREATE TABLE billing_credit_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  origin_kind varchar(32) NOT NULL, origin_key text NOT NULL, grant_period text NOT NULL,
  units bigint NOT NULL, available bigint NOT NULL, reserved bigint NOT NULL DEFAULT 0,
  captured bigint NOT NULL DEFAULT 0, expired bigint NOT NULL DEFAULT 0, revoked bigint NOT NULL DEFAULT 0,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_lot_nonnegative_check CHECK (units>=0 AND available>=0 AND reserved>=0 AND captured>=0 AND expired>=0 AND revoked>=0),
  CONSTRAINT billing_lot_conservation_check CHECK (available+reserved+captured+expired+revoked=units),
  UNIQUE(account_id,origin_kind,origin_key,grant_period), UNIQUE(account_id,id)
);
--> statement-breakpoint

CREATE TABLE billing_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id), workspace_id text NOT NULL, link_id uuid NOT NULL, actor_id text NOT NULL,
  action varchar(64) NOT NULL, input_hash varchar(128) NOT NULL, catalog_version varchar(80) NOT NULL,
  units bigint NOT NULL, expires_at timestamptz NOT NULL, accepted_operation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_quote_funding_link_fk FOREIGN KEY(account_id,workspace_id,link_id)
    REFERENCES billing_workspace_links(account_id,workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE billing_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text NOT NULL, actor_id text NOT NULL, action varchar(64) NOT NULL,
  idempotency_key varchar(128) NOT NULL, payload_hash varchar(128) NOT NULL, state varchar(32) NOT NULL,
  quote_id uuid REFERENCES billing_quotes(id), units bigint NOT NULL DEFAULT 0, evidence_version integer NOT NULL DEFAULT 0,
  reconciliation_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id,action,idempotency_key), UNIQUE(account_id,workspace_id,id)
);
--> statement-breakpoint

ALTER TABLE billing_quotes ADD CONSTRAINT billing_quotes_operation_fk FOREIGN KEY(accepted_operation_id) REFERENCES billing_operations(id);
--> statement-breakpoint

CREATE TABLE billing_allocations (
  operation_id uuid NOT NULL REFERENCES billing_operations(id), lot_id uuid NOT NULL REFERENCES billing_credit_lots(id),
  account_id uuid NOT NULL REFERENCES billing_accounts(id), workspace_id text NOT NULL,
  units bigint NOT NULL CHECK(units>0), state varchar(24) NOT NULL, PRIMARY KEY(operation_id,lot_id),
  CONSTRAINT billing_allocation_scoped_operation_fk FOREIGN KEY(account_id,workspace_id,operation_id) REFERENCES billing_operations(account_id,workspace_id,id),
  CONSTRAINT billing_allocation_account_lot_fk FOREIGN KEY(account_id,lot_id) REFERENCES billing_credit_lots(account_id,id)
);
--> statement-breakpoint

CREATE INDEX billing_alloc_account_idx ON billing_allocations(account_id);
--> statement-breakpoint

CREATE TABLE billing_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  workspace_id text, operation_id uuid REFERENCES billing_operations(id), lot_id uuid REFERENCES billing_credit_lots(id),
  event_kind varchar(40) NOT NULL, source_key text NOT NULL, units bigint NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(account_id,event_kind,source_key),
  CONSTRAINT billing_ledger_scoped_operation_fk FOREIGN KEY(account_id,workspace_id,operation_id) REFERENCES billing_operations(account_id,workspace_id,id),
  CONSTRAINT billing_ledger_account_lot_fk FOREIGN KEY(account_id,lot_id) REFERENCES billing_credit_lots(account_id,id),
  CONSTRAINT billing_ledger_operation_workspace_check CHECK(operation_id IS NULL OR workspace_id IS NOT NULL)
);
--> statement-breakpoint

CREATE TABLE billing_usage_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), scope_kind varchar(24) NOT NULL, scope_id text NOT NULL,
  meter varchar(48) NOT NULL, period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
  cap bigint NOT NULL CHECK(cap>=0), used bigint NOT NULL DEFAULT 0 CHECK(used>=0), reserved bigint NOT NULL DEFAULT 0 CHECK(reserved>=0),
  UNIQUE(scope_kind,scope_id,meter,period_start)
);
--> statement-breakpoint

CREATE TABLE billing_occupancy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id text NOT NULL, account_id uuid REFERENCES billing_accounts(id),
  meter varchar(48) NOT NULL, used bigint NOT NULL DEFAULT 0 CHECK(used>=0), reserved bigint NOT NULL DEFAULT 0 CHECK(reserved>=0),
  version integer NOT NULL DEFAULT 1, UNIQUE(workspace_id,meter)
);
--> statement-breakpoint

CREATE TABLE billing_resource_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), domain varchar(32) NOT NULL, resource_id text NOT NULL,
  workspace_id text NOT NULL, account_id uuid REFERENCES billing_accounts(id), funding_link_id uuid REFERENCES billing_workspace_links(id),
  meter varchar(48) NOT NULL, state varchar(24) NOT NULL, units bigint NOT NULL CHECK(units>=0),
  version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(domain,resource_id,meter),
  CONSTRAINT billing_resource_funding_link_fk FOREIGN KEY(account_id,workspace_id,funding_link_id) REFERENCES billing_workspace_links(account_id,workspace_id,id)
);
--> statement-breakpoint

CREATE TABLE billing_provider_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider varchar(32) NOT NULL, provider_event_id text NOT NULL,
  payload_hash varchar(128) NOT NULL, event_type text NOT NULL, payload jsonb NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz, attempts integer NOT NULL DEFAULT 0, UNIQUE(provider,provider_event_id)
);
--> statement-breakpoint

CREATE TABLE billing_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id text NOT NULL,
  account_id uuid NOT NULL REFERENCES billing_accounts(id), actor_id text NOT NULL,
  category varchar(32) NOT NULL CHECK(category IN ('too_expensive','not_ready','missing_feature','other')),
  message text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX billing_feedback_scope_idx ON billing_feedback(workspace_id,created_at DESC);
--> statement-breakpoint

-- Reservation records reference the existing billing_occupancy storage_bytes meter.
CREATE TABLE billing_media_quota_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id text NOT NULL,
  upload_id text NOT NULL,
  reservation_key varchar(128) NOT NULL,
  account_id uuid NOT NULL REFERENCES billing_accounts(id),
  requested_bytes bigint NOT NULL CHECK (requested_bytes > 0 AND requested_bytes <= 9000000000000000),
  actual_bytes bigint CHECK (actual_bytes IS NULL OR (actual_bytes >= 0 AND actual_bytes <= 9000000000000000)),
  state varchar(16) NOT NULL CHECK (state IN ('held', 'committed', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, reservation_key),
  UNIQUE (workspace_id, upload_id),
  UNIQUE (workspace_id, id),
  CHECK ((state = 'committed' AND actual_bytes IS NOT NULL) OR (state <> 'committed' AND actual_bytes IS NULL))
);
--> statement-breakpoint

CREATE INDEX billing_media_quota_reservations_actor_idx
  ON billing_media_quota_reservations(workspace_id, actor_id, created_at);
--> statement-breakpoint

CREATE TABLE billing_media_quota_deletions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  evidence_id text NOT NULL,
  deleted_bytes bigint NOT NULL CHECK (deleted_bytes >= 0 AND deleted_bytes <= 9000000000000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, reservation_id),
  UNIQUE (workspace_id, evidence_id),
  FOREIGN KEY (workspace_id, reservation_id)
    REFERENCES billing_media_quota_reservations(workspace_id, id)
);
--> statement-breakpoint

CREATE TABLE billing_provider_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid REFERENCES billing_accounts(id), kind varchar(48) NOT NULL,
  effect_key text NOT NULL UNIQUE, payload jsonb NOT NULL, state varchar(24) NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0, lease_token uuid, lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX billing_outbox_claim_idx ON billing_provider_outbox(available_at,created_at) WHERE state IN ('pending','retry');
--> statement-breakpoint

CREATE TABLE billing_purchase_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id uuid NOT NULL UNIQUE,
  workspace_id text NOT NULL, initiator_user_id uuid NOT NULL, order_id uuid NOT NULL UNIQUE, amount_minor bigint NOT NULL CHECK(amount_minor>0),
  currency varchar(3) NOT NULL, state varchar(32) NOT NULL DEFAULT 'pending', paid_minor bigint NOT NULL DEFAULT 0 CHECK(paid_minor>=0),
  authorized_minor bigint NOT NULL DEFAULT 0 CHECK(authorized_minor>=0), authorization_expires_at timestamptz,
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK(refunded_minor>=0), pending_refund_minor bigint NOT NULL DEFAULT 0 CHECK(pending_refund_minor>=0),
  evidence_version integer NOT NULL DEFAULT 1, provider varchar(32), provider_payment_id text,
  checkout_url text, checkout_session_id text,
  checkout_intent_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(pending_refund_minor<=greatest(paid_minor-refunded_minor,0))
);
--> statement-breakpoint

CREATE INDEX billing_purchase_workspace_idx ON billing_purchase_payments(workspace_id);
--> statement-breakpoint

CREATE TABLE billing_purchase_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), operation_id uuid NOT NULL REFERENCES billing_purchase_payments(operation_id),
  request_id text NOT NULL, initiator_user_id uuid NOT NULL, kind varchar(24) NOT NULL, amount_minor bigint NOT NULL DEFAULT 0,
  expected_version integer, supplier_evidence_id text, supplier_evidence_revision integer, supplier_evidence_hash varchar(64),
  state varchar(24) NOT NULL, provider_effect_id text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(operation_id,request_id)
);
--> statement-breakpoint

CREATE UNIQUE INDEX billing_purchase_capture_once ON billing_purchase_effects(operation_id) WHERE kind='capture';
--> statement-breakpoint

CREATE TABLE billing_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL REFERENCES billing_accounts(id),
  origin_reversal_key text NOT NULL UNIQUE, credit_debt_units bigint NOT NULL DEFAULT 0,
  amount_minor bigint NOT NULL DEFAULT 0, currency varchar(3), resolution varchar(24) NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE billing_referral_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_actor_id text NOT NULL,
  code_hash varchar(128) NOT NULL UNIQUE, state varchar(24) NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE billing_referral_attributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code_id uuid NOT NULL REFERENCES billing_referral_codes(id),
  referrer_actor_id text NOT NULL, referred_customer_id text NOT NULL UNIQUE,
  attributed_at timestamptz NOT NULL, qualifies_until timestamptz NOT NULL,
  service_start timestamptz, service_end timestamptz, state varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TABLE billing_referral_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), attribution_id uuid NOT NULL REFERENCES billing_referral_attributions(id),
  provider_invoice_id text NOT NULL, invoice_line_id text NOT NULL, currency varchar(3) NOT NULL,
  net_minor bigint NOT NULL, commission_minor bigint NOT NULL, reversed_minor bigint NOT NULL DEFAULT 0,
  rate_basis_points integer NOT NULL, source_hash varchar(128) NOT NULL, state varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(attribution_id,provider_invoice_id,invoice_line_id),
  CHECK(net_minor>=0 AND commission_minor>=0 AND reversed_minor>=0 AND reversed_minor<=commission_minor AND rate_basis_points>=0)
);
--> statement-breakpoint


-- Defense in depth: the financial event journal is append-only for application roles.
CREATE OR REPLACE FUNCTION billing_reject_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'billing ledger rows are immutable'; END $$;
--> statement-breakpoint

CREATE TRIGGER billing_ledger_append_only BEFORE UPDATE OR DELETE ON billing_ledger
FOR EACH ROW EXECUTE FUNCTION billing_reject_ledger_mutation();
--> statement-breakpoint
-- Reconciled from 0011_provisioning.sql; historical fixture kept unchanged.
CREATE TYPE provisioning_platform AS ENUM ('tiktok', 'instagram');
--> statement-breakpoint

CREATE TYPE provisioning_fulfillment_state AS ENUM ('pending', 'submitted', 'accepted', 'fulfilled', 'cancelled', 'rejected', 'expired');
--> statement-breakpoint

CREATE TYPE provisioning_payment_state AS ENUM ('pending', 'confirmed', 'failed', 'refund_pending', 'refunded');
--> statement-breakpoint

CREATE TYPE provisioning_recovery_state AS ENUM ('clear', 'confirmation_pending', 'reconciliation_required');
--> statement-breakpoint


CREATE TABLE provisioning_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id varchar(64) NOT NULL,
  external_offer_id varchar(160) NOT NULL,
  platform provisioning_platform NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  available_count integer NOT NULL DEFAULT 0 CHECK (available_count >= 0),
  verified_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL CHECK (valid_until > verified_at),
  active boolean NOT NULL DEFAULT true,
  source_evidence_ref varchar(256) NOT NULL,
  availability_mode varchar(16) NOT NULL CHECK (availability_mode IN ('local', 'indicative')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_offers_supplier_external_uq UNIQUE (supplier_id, external_offer_id)
);
--> statement-breakpoint

CREATE INDEX provisioning_offers_catalog_idx ON provisioning_offers (platform, active, valid_until);
--> statement-breakpoint


CREATE TABLE provisioning_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  creator_actor_id varchar(128) NOT NULL,
  offer_id uuid NOT NULL REFERENCES provisioning_offers(id) ON DELETE RESTRICT,
  offer_version integer NOT NULL CHECK (offer_version > 0),
  quote_price_minor integer NOT NULL CHECK (quote_price_minor >= 0),
  currency varchar(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  quote_snapshot jsonb NOT NULL,
  billing_authorization_ref varchar(256),
  billing_authorization_expires_at timestamptz,
  fulfillment_state provisioning_fulfillment_state NOT NULL DEFAULT 'pending',
  payment_state provisioning_payment_state NOT NULL DEFAULT 'pending',
  recovery_state provisioning_recovery_state NOT NULL DEFAULT 'clear',
  cancel_requested_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_orders_workspace_id_uq UNIQUE (workspace_id, id)
);
--> statement-breakpoint

CREATE INDEX provisioning_orders_workspace_created_idx ON provisioning_orders (workspace_id, created_at DESC);
--> statement-breakpoint


CREATE TABLE provisioning_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id varchar(64) NOT NULL,
  external_unit_id varchar(160) NOT NULL,
  offer_id uuid NOT NULL REFERENCES provisioning_offers(id) ON DELETE RESTRICT,
  platform provisioning_platform NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'reserved', 'delivered', 'quarantined', 'retired')),
  source_evidence_ref varchar(256) NOT NULL,
  secret_ref varchar(256),
  origin_workspace_id uuid,
  origin_order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_units_supplier_external_uq UNIQUE (supplier_id, external_unit_id),
  CONSTRAINT provisioning_units_origin_identity_uq UNIQUE (id, origin_workspace_id, origin_order_id),
  CONSTRAINT provisioning_units_origin_order_fk FOREIGN KEY (origin_order_id, origin_workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE INDEX provisioning_units_available_idx ON provisioning_units (platform, state);
--> statement-breakpoint


CREATE TABLE provisioning_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  unit_id uuid NOT NULL REFERENCES provisioning_units(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  released_at timestamptz,
  release_evidence_ref varchar(256),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_reservations_order_workspace_fk FOREIGN KEY (order_id, workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE UNIQUE INDEX provisioning_reservations_active_unit_uq ON provisioning_reservations (unit_id) WHERE released_at IS NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX provisioning_reservations_active_order_uq ON provisioning_reservations (order_id) WHERE released_at IS NULL;
--> statement-breakpoint

CREATE INDEX provisioning_reservations_expiry_idx ON provisioning_reservations (expires_at) WHERE released_at IS NULL;
--> statement-breakpoint


CREATE TABLE provisioning_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  kind varchar(16) NOT NULL CHECK (kind IN ('checkout', 'submit', 'cancel', 'refund', 'lookup', 'handoff')),
  operation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  provider_namespace varchar(64) NOT NULL,
  external_reference varchar(256),
  request_hash varchar(128) NOT NULL,
  dispatch_status varchar(16) NOT NULL DEFAULT 'queued' CHECK (dispatch_status IN ('queued', 'dispatching', 'unknown', 'confirmed', 'failed')),
  lease_owner varchar(128),
  lease_until timestamptz,
  fence_version integer NOT NULL DEFAULT 1 CHECK (fence_version > 0),
  evidence_ref varchar(256),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_operations_order_workspace_fk FOREIGN KEY (order_id, workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT provisioning_operations_semantic_uq UNIQUE (order_id, kind, generation),
  CONSTRAINT provisioning_operations_operation_id_uq UNIQUE (operation_id)
);
--> statement-breakpoint

CREATE INDEX provisioning_operations_recovery_idx ON provisioning_operations (dispatch_status, next_attempt_at);
--> statement-breakpoint


CREATE TABLE provisioning_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_namespace varchar(64) NOT NULL,
  event_id varchar(256) NOT NULL,
  payload_digest varchar(128) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  sanitized_payload jsonb NOT NULL,
  evidence_ref varchar(256),
  authentication_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  operation_id uuid,
  source_version varchar(128),
  processing_status varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (processing_status IN ('pending', 'processing', 'processed', 'awaiting_prerequisite', 'quarantined')),
  processing_reason varchar(256),
  CONSTRAINT provisioning_events_provider_event_uq UNIQUE (provider_namespace, event_id)
);
--> statement-breakpoint

CREATE INDEX provisioning_events_replay_idx ON provisioning_events (processing_status, received_at);
--> statement-breakpoint


CREATE TABLE provisioning_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  activated_by_actor_id varchar(128) NOT NULL,
  activated_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  released_by_actor_id varchar(128),
  release_reason varchar(256),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CONSTRAINT provisioning_assignments_order_workspace_fk FOREIGN KEY (order_id, workspace_id)
    REFERENCES provisioning_orders(id, workspace_id) ON DELETE RESTRICT,
  CONSTRAINT provisioning_assignments_unit_origin_fk FOREIGN KEY (unit_id, workspace_id, order_id)
    REFERENCES provisioning_units(id, origin_workspace_id, origin_order_id) ON DELETE RESTRICT
);
--> statement-breakpoint

CREATE UNIQUE INDEX provisioning_assignments_active_unit_uq ON provisioning_assignments (unit_id) WHERE released_at IS NULL;
--> statement-breakpoint

CREATE UNIQUE INDEX provisioning_assignments_active_order_uq ON provisioning_assignments (order_id) WHERE released_at IS NULL;
--> statement-breakpoint


CREATE TABLE provisioning_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  actor_id varchar(128) NOT NULL,
  action varchar(32) NOT NULL,
  client_key varchar(128) NOT NULL,
  input_hash varchar(128) NOT NULL,
  resource_id uuid,
  result jsonb,
  status varchar(16) NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_requests_dedupe_uq UNIQUE (workspace_id, actor_id, action, client_key)
);
--> statement-breakpoint

CREATE INDEX provisioning_requests_resource_idx ON provisioning_requests (workspace_id, resource_id);
--> statement-breakpoint


CREATE TABLE provisioning_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  order_id uuid,
  topic varchar(96) NOT NULL,
  idempotency_key varchar(192) NOT NULL,
  payload jsonb NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'delivered', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_owner varchar(128),
  lease_until timestamptz,
  next_attempt_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provisioning_outbox_event_id_uq UNIQUE (event_id),
  CONSTRAINT provisioning_outbox_idempotency_uq UNIQUE (idempotency_key)
);
--> statement-breakpoint

CREATE INDEX provisioning_outbox_pending_idx ON provisioning_outbox (status, next_attempt_at, created_at);
--> statement-breakpoint
-- Reconciled from 0012_billing_resource_allocation_workspace_id_unique.sql; historical fixture kept unchanged.
-- Required by Publishing's tenant-scoped composite reference to an allocation.
-- The UUID primary key remains unchanged; this adds no cross-tenant reference path.
ALTER TABLE billing_resource_allocations
  ADD CONSTRAINT billing_resource_allocations_workspace_id_unique
  UNIQUE (workspace_id, id);
