-- Domain-owned payload only. Root registers the 0004 prefix in the shared journal.
-- Identity 0002 publishes identity_workspaces(id) and users(id); this payload
-- binds to those shared authorities and does not recreate either table.
CREATE TABLE intelligence_workspace_state (
  workspace_id uuid PRIMARY KEY, generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  audience_set_version integer NOT NULL DEFAULT 1 CHECK (audience_set_version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE intelligence_competitors (
  workspace_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), name varchar(160) NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  normalized_website varchar(2048), description varchar(4000) NOT NULL DEFAULT '', meta_page_id varchar(64), version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz,
  PRIMARY KEY(workspace_id,id), CHECK (normalized_website IS NULL OR length(normalized_website)<=2048),CHECK(meta_page_id IS NULL OR meta_page_id ~ '^[0-9]{1,32}$')
);
CREATE UNIQUE INDEX intelligence_competitors_active_site_uq ON intelligence_competitors(workspace_id,normalized_website) WHERE archived_at IS NULL AND normalized_website IS NOT NULL;
CREATE INDEX intelligence_competitors_active_idx ON intelligence_competitors(workspace_id,created_at,id) WHERE archived_at IS NULL;
CREATE TABLE intelligence_audiences (
  workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),client_row_key varchar(128),name varchar(160) NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 160),normalized_name varchar(320) NOT NULL,
  description varchar(4000) NOT NULL DEFAULT '',position integer NOT NULL CHECK(position>=0),version integer NOT NULL DEFAULT 1 CHECK(version>0),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),archived_at timestamptz,
  PRIMARY KEY(workspace_id,id),CHECK(position>=0),CHECK(version>0),CHECK(length(btrim(normalized_name)) BETWEEN 1 AND 320)
);
CREATE UNIQUE INDEX intelligence_audiences_active_name_uq ON intelligence_audiences(workspace_id,normalized_name) WHERE archived_at IS NULL;
CREATE INDEX intelligence_audiences_order_idx ON intelligence_audiences(workspace_id,position) WHERE archived_at IS NULL;
CREATE TABLE intelligence_evidence (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),kind varchar(32) NOT NULL CHECK(kind IN ('manual_customer','competitor_ad','trend_source')),
 origin varchar(16) NOT NULL CHECK(origin IN ('manual','provider')),provider varchar(48),provider_version varchar(64),external_id varchar(256),identity_digest varchar(128),current_revision integer NOT NULL DEFAULT 1 CHECK(current_revision>0),version integer NOT NULL DEFAULT 1 CHECK(version>0),redacted_at timestamptz,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,id)
);
CREATE UNIQUE INDEX intelligence_evidence_provider_identity_uq ON intelligence_evidence(workspace_id,provider,provider_version,external_id) WHERE provider IS NOT NULL AND provider_version IS NOT NULL AND external_id IS NOT NULL;
CREATE UNIQUE INDEX intelligence_evidence_digest_identity_uq ON intelligence_evidence(workspace_id,provider,provider_version,identity_digest) WHERE provider IS NOT NULL AND provider_version IS NOT NULL AND external_id IS NULL AND identity_digest IS NOT NULL;
CREATE TABLE intelligence_evidence_revisions (
 workspace_id uuid NOT NULL,evidence_id uuid NOT NULL,revision integer NOT NULL CHECK(revision>0),excerpt varchar(10000),payload jsonb,reference_url varchar(2048),observed_at timestamptz,captured_at timestamptz NOT NULL DEFAULT now(),origin varchar(16) NOT NULL,provider varchar(48),provider_version varchar(64),external_id varchar(256),dedupe_digest varchar(128),
 PRIMARY KEY(workspace_id,evidence_id,revision),FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id),CHECK(payload IS NULL OR octet_length(payload::text)<=65536)
);
CREATE TABLE intelligence_insights (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),kind varchar(16) NOT NULL CHECK(kind IN ('customer','trend')),title varchar(200) NOT NULL,body varchar(10000) NOT NULL,derivation varchar(16) NOT NULL CHECK(derivation IN ('manual','provider')),status varchar(16) NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','accepted','stale','archived','redacted')),provider_metadata jsonb,version integer NOT NULL DEFAULT 1 CHECK(version>0),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,id)
);
CREATE TABLE intelligence_insight_sources (
 workspace_id uuid NOT NULL,insight_id uuid NOT NULL,evidence_id uuid NOT NULL,revision integer NOT NULL,PRIMARY KEY(workspace_id,insight_id,evidence_id),FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id),FOREIGN KEY(workspace_id,evidence_id,revision) REFERENCES intelligence_evidence_revisions(workspace_id,evidence_id,revision)
);
CREATE TABLE intelligence_research_jobs (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),requested_by uuid NOT NULL,type varchar(32) NOT NULL CHECK(type IN ('competitor_ads','customer_analysis','trends','customer_sources','trend_sources')),scope_hash varchar(128) NOT NULL,input_refs jsonb NOT NULL,provider varchar(48) NOT NULL,config_revision varchar(64) NOT NULL,state varchar(16) NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','partial','failed','cancelled')),attempt integer NOT NULL DEFAULT 0 CHECK(attempt BETWEEN 0 AND 1),fencing_token uuid,lease_until timestamptz,queued_at timestamptz NOT NULL DEFAULT now(),started_at timestamptz,finished_at timestamptz,safe_reason varchar(64),provider_request_id varchar(256),generation integer NOT NULL,billing_state varchar(16) NOT NULL DEFAULT 'not_required',billing_reference varchar(256),PRIMARY KEY(workspace_id,id)
);
ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_lifecycle_ck CHECK ((state='queued' AND started_at IS NULL AND finished_at IS NULL) OR (state='running' AND started_at IS NOT NULL AND finished_at IS NULL) OR (state IN ('succeeded','partial','failed','cancelled') AND finished_at IS NOT NULL));
CREATE UNIQUE INDEX intelligence_jobs_active_scope_uq ON intelligence_research_jobs(workspace_id,type,scope_hash) WHERE state IN ('queued','running');
CREATE INDEX intelligence_jobs_queue_idx ON intelligence_research_jobs(queued_at) WHERE state IN ('queued','running');
CREATE TABLE intelligence_research_job_inputs (
 workspace_id uuid NOT NULL,job_id uuid NOT NULL,position integer NOT NULL,target_type varchar(16) NOT NULL,competitor_id uuid,target_version integer,source_evidence_id uuid,source_revision integer,
 PRIMARY KEY(workspace_id,job_id,position),FOREIGN KEY(workspace_id,job_id) REFERENCES intelligence_research_jobs(workspace_id,id),FOREIGN KEY(workspace_id,competitor_id) REFERENCES intelligence_competitors(workspace_id,id),FOREIGN KEY(workspace_id,source_evidence_id,source_revision) REFERENCES intelligence_evidence_revisions(workspace_id,evidence_id,revision),
 CHECK(position>=0),CHECK((target_type='competitor' AND competitor_id IS NOT NULL AND target_version IS NOT NULL AND source_evidence_id IS NULL AND source_revision IS NULL) OR (target_type='source' AND competitor_id IS NULL AND target_version IS NULL AND source_evidence_id IS NOT NULL AND source_revision IS NOT NULL))
);
CREATE TABLE intelligence_research_batches (
 workspace_id uuid NOT NULL,id uuid NOT NULL DEFAULT gen_random_uuid(),job_id uuid NOT NULL,outcome varchar(16) NOT NULL CHECK(outcome IN ('succeeded','partial')),received_at timestamptz NOT NULL DEFAULT now(),returned_count integer NOT NULL CHECK(returned_count BETWEEN 0 AND 100),inserted_count integer NOT NULL CHECK(inserted_count BETWEEN 0 AND 100),incomplete_reason varchar(64),PRIMARY KEY(workspace_id,id),UNIQUE(workspace_id,job_id),FOREIGN KEY(workspace_id,job_id) REFERENCES intelligence_research_jobs(workspace_id,id)
);
CREATE TABLE intelligence_research_settlement_evidence (
 workspace_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), job_id uuid NOT NULL, reservation_id uuid NOT NULL,
 batch_id uuid NOT NULL, catalog_action varchar(48) NOT NULL CHECK(catalog_action='intelligence.research'),
 provider varchar(48) NOT NULL, purpose varchar(32) NOT NULL, config_revision varchar(128) NOT NULL,
 generation integer NOT NULL CHECK(generation>0), committed_generation integer NOT NULL CHECK(committed_generation>=generation), fence_token uuid NOT NULL, fence_version integer NOT NULL CHECK(fence_version>0),
 provider_request_id varchar(256), usage_reference varchar(256), provider_units varchar(16), outcome varchar(16) NOT NULL CHECK(outcome IN ('billable','unknown')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,job_id), UNIQUE(reservation_id),
 FOREIGN KEY(workspace_id,job_id) REFERENCES intelligence_research_jobs(workspace_id,id),
 FOREIGN KEY(workspace_id,batch_id) REFERENCES intelligence_research_batches(workspace_id,id),
 CHECK(committed_generation>=generation),
 CHECK(provider_units IS NULL OR provider_units ~ '^[1-9][0-9]{0,2}$' OR provider_units='1000'),
 CHECK(outcome<>'billable' OR (provider_request_id IS NOT NULL AND usage_reference IS NOT NULL AND provider_request_id=usage_reference AND provider_units IS NOT NULL))
);
CREATE TABLE intelligence_batch_observations (
 workspace_id uuid NOT NULL,batch_id uuid NOT NULL,evidence_id uuid NOT NULL,revision integer NOT NULL,target_type varchar(16) NOT NULL,target_id uuid NOT NULL,competitor_id uuid,target_version integer NOT NULL CHECK(target_version>0),captured_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,batch_id,evidence_id,revision,target_type,target_id,target_version),FOREIGN KEY(workspace_id,batch_id) REFERENCES intelligence_research_batches(workspace_id,id),FOREIGN KEY(workspace_id,evidence_id,revision) REFERENCES intelligence_evidence_revisions(workspace_id,evidence_id,revision),FOREIGN KEY(workspace_id,competitor_id) REFERENCES intelligence_competitors(workspace_id,id),CHECK((target_type='competitor' AND competitor_id=target_id) OR (target_type<>'competitor' AND competitor_id IS NULL))
);
CREATE TABLE intelligence_mutation_receipts (
 workspace_id uuid NOT NULL,actor_id uuid NOT NULL,operation varchar(64) NOT NULL,key varchar(128) NOT NULL,input_digest varchar(128),state varchar(16) NOT NULL DEFAULT 'committed' CHECK(state IN ('committed','scrubbed')),result jsonb,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,actor_id,operation,key),CHECK(state<>'scrubbed' OR (input_digest IS NULL AND result IS NULL))
);
CREATE TABLE intelligence_receipt_sources (
 workspace_id uuid NOT NULL,actor_id uuid NOT NULL,operation varchar(64) NOT NULL,key varchar(128) NOT NULL,evidence_id uuid NOT NULL,insight_id uuid,PRIMARY KEY(workspace_id,actor_id,operation,key,evidence_id),FOREIGN KEY(workspace_id,actor_id,operation,key) REFERENCES intelligence_mutation_receipts(workspace_id,actor_id,operation,key),FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id),FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id)
);
CREATE TABLE intelligence_invalidation_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,generation integer NOT NULL,event_type varchar(16) NOT NULL CHECK(event_type IN ('corrected','redacted')),evidence_id uuid,insight_id uuid,destination varchar(48) NOT NULL,acknowledged_at timestamptz,consumer_receipt_id varchar(256),consumer_generation integer,attempts integer NOT NULL DEFAULT 0,safe_error varchar(64),created_at timestamptz NOT NULL DEFAULT now(),CHECK(acknowledged_at IS NULL OR (consumer_receipt_id IS NOT NULL AND consumer_generation>=generation))
);
CREATE INDEX intelligence_outbox_pending_idx ON intelligence_invalidation_outbox(created_at) WHERE acknowledged_at IS NULL;
ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_evidence_fk FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id);
ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_insight_fk FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id);

ALTER TABLE intelligence_workspace_state ADD CONSTRAINT intelligence_state_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_competitors ADD CONSTRAINT intelligence_competitor_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_audiences ADD CONSTRAINT intelligence_audience_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_evidence ADD CONSTRAINT intelligence_evidence_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_evidence_revisions ADD CONSTRAINT intelligence_revision_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_insights ADD CONSTRAINT intelligence_insight_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_insight_sources ADD CONSTRAINT intelligence_insight_source_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_requester_fk FOREIGN KEY(requested_by) REFERENCES users(id);
ALTER TABLE intelligence_research_job_inputs ADD CONSTRAINT intelligence_job_input_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_research_batches ADD CONSTRAINT intelligence_batch_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_batch_observations ADD CONSTRAINT intelligence_observation_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_mutation_receipts ADD CONSTRAINT intelligence_receipt_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_mutation_receipts ADD CONSTRAINT intelligence_receipt_actor_fk FOREIGN KEY(actor_id) REFERENCES users(id);
ALTER TABLE intelligence_receipt_sources ADD CONSTRAINT intelligence_receipt_source_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
),
 CHECK(outcome<>'billable' OR (provider_request_id IS NOT NULL AND usage_reference IS NOT NULL AND provider_request_id=usage_reference AND provider_units IS NOT NULL))
);
CREATE TABLE intelligence_batch_observations (
 workspace_id uuid NOT NULL,batch_id uuid NOT NULL,evidence_id uuid NOT NULL,revision integer NOT NULL,target_type varchar(16) NOT NULL,target_id uuid NOT NULL,competitor_id uuid,target_version integer NOT NULL CHECK(target_version>0),captured_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,batch_id,evidence_id,revision,target_type,target_id,target_version),FOREIGN KEY(workspace_id,batch_id) REFERENCES intelligence_research_batches(workspace_id,id),FOREIGN KEY(workspace_id,evidence_id,revision) REFERENCES intelligence_evidence_revisions(workspace_id,evidence_id,revision),FOREIGN KEY(workspace_id,competitor_id) REFERENCES intelligence_competitors(workspace_id,id),CHECK((target_type='competitor' AND competitor_id=target_id) OR (target_type<>'competitor' AND competitor_id IS NULL))
);
CREATE TABLE intelligence_mutation_receipts (
 workspace_id uuid NOT NULL,actor_id uuid NOT NULL,operation varchar(64) NOT NULL,key varchar(128) NOT NULL,input_digest varchar(128),state varchar(16) NOT NULL DEFAULT 'committed' CHECK(state IN ('committed','scrubbed')),result jsonb,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,actor_id,operation,key),CHECK(state<>'scrubbed' OR (input_digest IS NULL AND result IS NULL))
);
CREATE TABLE intelligence_receipt_sources (
 workspace_id uuid NOT NULL,actor_id uuid NOT NULL,operation varchar(64) NOT NULL,key varchar(128) NOT NULL,evidence_id uuid NOT NULL,insight_id uuid,PRIMARY KEY(workspace_id,actor_id,operation,key,evidence_id),FOREIGN KEY(workspace_id,actor_id,operation,key) REFERENCES intelligence_mutation_receipts(workspace_id,actor_id,operation,key),FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id),FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id)
);
CREATE TABLE intelligence_invalidation_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,generation integer NOT NULL,event_type varchar(16) NOT NULL CHECK(event_type IN ('corrected','redacted')),evidence_id uuid,insight_id uuid,destination varchar(48) NOT NULL,acknowledged_at timestamptz,consumer_receipt_id varchar(256),consumer_generation integer,attempts integer NOT NULL DEFAULT 0,safe_error varchar(64),created_at timestamptz NOT NULL DEFAULT now(),CHECK(acknowledged_at IS NULL OR (consumer_receipt_id IS NOT NULL AND consumer_generation>=generation))
);
CREATE INDEX intelligence_outbox_pending_idx ON intelligence_invalidation_outbox(created_at) WHERE acknowledged_at IS NULL;
ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_evidence_fk FOREIGN KEY(workspace_id,evidence_id) REFERENCES intelligence_evidence(workspace_id,id);
ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_insight_fk FOREIGN KEY(workspace_id,insight_id) REFERENCES intelligence_insights(workspace_id,id);

ALTER TABLE intelligence_workspace_state ADD CONSTRAINT intelligence_state_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_competitors ADD CONSTRAINT intelligence_competitor_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_audiences ADD CONSTRAINT intelligence_audience_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_evidence ADD CONSTRAINT intelligence_evidence_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_evidence_revisions ADD CONSTRAINT intelligence_revision_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_insights ADD CONSTRAINT intelligence_insight_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_insight_sources ADD CONSTRAINT intelligence_insight_source_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_research_jobs ADD CONSTRAINT intelligence_job_requester_fk FOREIGN KEY(requested_by) REFERENCES users(id);
ALTER TABLE intelligence_research_job_inputs ADD CONSTRAINT intelligence_job_input_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_research_batches ADD CONSTRAINT intelligence_batch_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_batch_observations ADD CONSTRAINT intelligence_observation_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_mutation_receipts ADD CONSTRAINT intelligence_receipt_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_mutation_receipts ADD CONSTRAINT intelligence_receipt_actor_fk FOREIGN KEY(actor_id) REFERENCES users(id);
ALTER TABLE intelligence_receipt_sources ADD CONSTRAINT intelligence_receipt_source_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
ALTER TABLE intelligence_invalidation_outbox ADD CONSTRAINT intelligence_outbox_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE CASCADE;
