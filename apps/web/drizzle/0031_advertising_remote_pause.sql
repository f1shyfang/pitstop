-- Registered0031: dedicated remote pause; the reviewed candidate body follows verbatim.
-- PROPOSAL ONLY. Root owns allocator31 and registration after22/23.
-- Legacy possibly-sent steps remain without a transport reservation/proof.
ALTER TABLE advertising_campaigns ADD COLUMN stop_state varchar(40) NOT NULL DEFAULT 'none', ADD COLUMN current_stop_id uuid, ADD CONSTRAINT advertising_campaigns_stop_state_ck CHECK ((stop_state='none' AND current_stop_id IS NULL) OR (stop_state IN ('requested','reserved','reconciling','configured_paused_observed','manual_resolution_required') AND current_stop_id IS NOT NULL));
--> statement-breakpoint
ALTER TABLE advertising_operation_steps ADD COLUMN dispatch_reservation_id uuid;
--> statement-breakpoint
CREATE TABLE advertising_stop_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  campaign_revision bigint NOT NULL,
  intent_generation bigint NOT NULL,
  connection_id uuid NOT NULL,
  connection_revision bigint NOT NULL,
  account_id uuid NOT NULL,
  account_revision bigint NOT NULL,
  remote_account_id varchar(64) NOT NULL,
  remote_campaign_id varchar(64) NOT NULL,
  review_hash varchar(64) NOT NULL,
  configured_status varchar(24) NOT NULL CHECK(configured_status IN ('PAUSED','ACTIVE')),
  dispatch_snapshot_hash varchar(64) NOT NULL CHECK(dispatch_snapshot_hash ~ '^[a-f0-9]{64}$'),
  originals_quiescent_at_review boolean NOT NULL,
  read_boundary_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_stop_id uuid,
  consumed_at timestamptz,
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  CONSTRAINT advertising_stop_reviews_scope_uq UNIQUE(workspace_id,campaign_id,id),
  CONSTRAINT advertising_stop_reviews_campaign_fk FOREIGN KEY(workspace_id,campaign_id) REFERENCES advertising_campaigns(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_reviews_connection_fk FOREIGN KEY(workspace_id,connection_id) REFERENCES advertising_connections(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_reviews_account_fk FOREIGN KEY(workspace_id,account_id) REFERENCES advertising_accounts(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_reviews_version_ck CHECK(campaign_revision BETWEEN 1 AND 9000000000000000 AND intent_generation BETWEEN 1 AND 9000000000000000 AND connection_revision>0 AND account_revision>0),
  CONSTRAINT advertising_stop_reviews_target_ck CHECK(remote_account_id ~ '^act_[1-9][0-9]{0,59}$' AND remote_campaign_id ~ '^[1-9][0-9]{0,63}$'),
  CONSTRAINT advertising_stop_reviews_hash_ck CHECK(review_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT advertising_stop_reviews_freshness_ck CHECK(observed_at<=created_at AND observed_at>=created_at-interval '60 seconds' AND expires_at=created_at+interval '10 minutes'),
  CONSTRAINT advertising_stop_reviews_consumed_ck CHECK((consumed_stop_id IS NULL)=(consumed_at IS NULL))
);
--> statement-breakpoint
CREATE TABLE advertising_stop_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  review_id uuid NOT NULL,
  supersedes_id uuid,
  expected_revision bigint NOT NULL,
  expected_intent_generation bigint NOT NULL,
  revision bigint NOT NULL,
  intent_generation bigint NOT NULL,
  connection_id uuid NOT NULL,
  connection_revision bigint NOT NULL,
  account_id uuid NOT NULL,
  account_revision bigint NOT NULL,
  remote_account_id varchar(64) NOT NULL,
  remote_campaign_id varchar(64) NOT NULL,
  state varchar(40) NOT NULL DEFAULT 'requested',
  fence bigint NOT NULL DEFAULT 0,
  lease_owner varchar(128),
  lease_expires_at timestamptz,
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT advertising_stop_intents_scope_uq UNIQUE(workspace_id,campaign_id,id),
  CONSTRAINT advertising_stop_intents_target_uq UNIQUE(workspace_id,campaign_id,id,remote_account_id,remote_campaign_id),
  CONSTRAINT advertising_stop_intents_generation_uq UNIQUE(workspace_id,campaign_id,intent_generation),
  CONSTRAINT advertising_stop_intents_review_uq UNIQUE(review_id),
  CONSTRAINT advertising_stop_intents_campaign_fk FOREIGN KEY(workspace_id,campaign_id) REFERENCES advertising_campaigns(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_intents_supersedes_fk FOREIGN KEY(workspace_id,campaign_id,supersedes_id) REFERENCES advertising_stop_intents(workspace_id,campaign_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_intents_review_fk FOREIGN KEY(workspace_id,campaign_id,review_id) REFERENCES advertising_stop_reviews(workspace_id,campaign_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_intents_connection_fk FOREIGN KEY(workspace_id,connection_id) REFERENCES advertising_connections(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_intents_account_fk FOREIGN KEY(workspace_id,account_id) REFERENCES advertising_accounts(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_intents_version_ck CHECK(expected_revision BETWEEN 1 AND 8999999999999999 AND revision=expected_revision+1 AND expected_intent_generation BETWEEN 1 AND 8999999999999999 AND intent_generation=expected_intent_generation+1 AND connection_revision>0 AND account_revision>0 AND fence>=0),
  CONSTRAINT advertising_stop_intents_target_ck CHECK(remote_account_id ~ '^act_[1-9][0-9]{0,59}$' AND remote_campaign_id ~ '^[1-9][0-9]{0,63}$'),
  CONSTRAINT advertising_stop_intents_state_ck CHECK(state IN ('requested','reserved','reconciling','configured_paused_observed','manual_resolution_required','superseded')),
  CONSTRAINT advertising_stop_intents_lease_ck CHECK((lease_owner IS NULL)=(lease_expires_at IS NULL))
);
CREATE UNIQUE INDEX advertising_stop_intents_unresolved_uq ON advertising_stop_intents(workspace_id,campaign_id) WHERE state IN ('requested','reserved','reconciling','manual_resolution_required');
--> statement-breakpoint
ALTER TABLE advertising_campaigns ADD CONSTRAINT advertising_campaigns_current_stop_fk FOREIGN KEY(workspace_id,id,current_stop_id) REFERENCES advertising_stop_intents(workspace_id,campaign_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE advertising_stop_reviews ADD CONSTRAINT advertising_stop_reviews_consumed_fk FOREIGN KEY(workspace_id,campaign_id,consumed_stop_id) REFERENCES advertising_stop_intents(workspace_id,campaign_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE TABLE advertising_stop_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_key varchar(128) NOT NULL,
  request_hash varchar(64) NOT NULL,
  stop_id uuid NOT NULL,
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT advertising_stop_requests_key_uq UNIQUE(workspace_id,actor_id,request_key),
  CONSTRAINT advertising_stop_requests_intent_fk FOREIGN KEY(workspace_id,campaign_id,stop_id) REFERENCES advertising_stop_intents(workspace_id,campaign_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_requests_key_ck CHECK(length(request_key) BETWEEN 16 AND 128 AND request_key !~ '[^!-~]'),
  CONSTRAINT advertising_stop_requests_hash_ck CHECK(request_hash ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE advertising_dispatch_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  source_kind varchar(16) NOT NULL,
  operation_id uuid,
  step_ordinal integer,
  stop_id uuid,
  intent_generation bigint NOT NULL,
  fence bigint NOT NULL,
  request_hash varchar(64) NOT NULL,
  worker_id varchar(128) NOT NULL,
  token_hash varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT advertising_dispatch_reservations_scope_uq UNIQUE(workspace_id,campaign_id,id),
  CONSTRAINT advertising_dispatch_reservations_step_identity_uq UNIQUE(workspace_id,operation_id,step_ordinal,id),
  CONSTRAINT advertising_dispatch_reservations_operation_uq UNIQUE(workspace_id,operation_id,step_ordinal,fence),
  CONSTRAINT advertising_dispatch_reservations_stop_uq UNIQUE(stop_id),
  CONSTRAINT advertising_dispatch_reservations_campaign_fk FOREIGN KEY(workspace_id,campaign_id) REFERENCES advertising_campaigns(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_dispatch_reservations_operation_fk FOREIGN KEY(workspace_id,campaign_id,operation_id) REFERENCES advertising_operations(workspace_id,campaign_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_dispatch_reservations_step_fk FOREIGN KEY(workspace_id,operation_id,step_ordinal) REFERENCES advertising_operation_steps(workspace_id,operation_id,ordinal) ON DELETE RESTRICT,
  CONSTRAINT advertising_dispatch_reservations_stop_fk FOREIGN KEY(workspace_id,campaign_id,stop_id) REFERENCES advertising_stop_intents(workspace_id,campaign_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_dispatch_reservations_source_ck CHECK((source_kind='operation' AND operation_id IS NOT NULL AND step_ordinal IS NOT NULL AND step_ordinal>=0 AND stop_id IS NULL) OR (source_kind='pause' AND operation_id IS NULL AND step_ordinal IS NULL AND stop_id IS NOT NULL)),
  CONSTRAINT advertising_dispatch_reservations_version_ck CHECK(intent_generation BETWEEN 1 AND 9000000000000000 AND fence>0),
  CONSTRAINT advertising_dispatch_reservations_hash_ck CHECK(request_hash ~ '^[a-f0-9]{64}$' AND token_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT advertising_dispatch_reservations_worker_ck CHECK(length(worker_id) BETWEEN 1 AND 128)
);
--> statement-breakpoint
ALTER TABLE advertising_operation_steps ADD CONSTRAINT advertising_operation_steps_dispatch_fk FOREIGN KEY(workspace_id,operation_id,ordinal,dispatch_reservation_id) REFERENCES advertising_dispatch_reservations(workspace_id,operation_id,step_ordinal,id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE TABLE advertising_dispatch_terminal_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  outcome varchar(32) NOT NULL,
  result_hash varchar(64) NOT NULL,
  provider_id varchar(255),
  parent_provider_id varchar(255),
  provider_status varchar(40),
  safe_error varchar(300),
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT advertising_dispatch_terminal_receipts_reservation_uq UNIQUE(reservation_id),
  CONSTRAINT advertising_dispatch_terminal_receipts_scope_uq UNIQUE(workspace_id,campaign_id,id),
  CONSTRAINT advertising_dispatch_terminal_receipts_reservation_fk FOREIGN KEY(workspace_id,campaign_id,reservation_id) REFERENCES advertising_dispatch_reservations(workspace_id,campaign_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_dispatch_terminal_receipts_outcome_ck CHECK(outcome IN ('confirmed_response','definitive_no_effect','unknown')),
  CONSTRAINT advertising_dispatch_terminal_receipts_hash_ck CHECK(result_hash ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE advertising_stop_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  stop_id uuid NOT NULL,
  remote_account_id varchar(64) NOT NULL,
  remote_campaign_id varchar(64) NOT NULL,
  configured_status varchar(24),
  provider_observed_at timestamptz,
  fence bigint NOT NULL,
  read_started_at timestamptz NOT NULL,
  authoritative boolean NOT NULL,
  dispatch_snapshot_hash varchar(64) NOT NULL,
  audit_id uuid NOT NULL REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
  original_dispatches_quiescent boolean NOT NULL,
  quiescence_checked_at timestamptz,
  observed_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT advertising_stop_observations_stop_fk FOREIGN KEY(workspace_id,campaign_id,stop_id,remote_account_id,remote_campaign_id) REFERENCES advertising_stop_intents(workspace_id,campaign_id,id,remote_account_id,remote_campaign_id) ON DELETE RESTRICT,
  CONSTRAINT advertising_stop_observations_status_ck CHECK((configured_status IS NULL AND provider_observed_at IS NULL) OR (configured_status IN ('PAUSED','ACTIVE') AND provider_observed_at IS NOT NULL)),
  CONSTRAINT advertising_stop_observations_snapshot_ck CHECK(dispatch_snapshot_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT advertising_stop_observations_fence_ck CHECK(fence>0 AND fence<=9000000000000000 AND observed_at>=read_started_at AND (authoritative OR NOT original_dispatches_quiescent)),
  CONSTRAINT advertising_stop_observations_quiescence_ck CHECK((original_dispatches_quiescent AND quiescence_checked_at IS NOT NULL AND observed_at>quiescence_checked_at) OR (NOT original_dispatches_quiescent AND quiescence_checked_at IS NULL))
);
--> statement-breakpoint
CREATE FUNCTION public.advertising_preserve_stop_fact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Advertising original dispatch and stop facts are immutable' USING ERRCODE='55000';
END; $$;
--> statement-breakpoint
CREATE FUNCTION public.advertising_guard_stop_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN
    RAISE EXCEPTION 'Advertising stop reviews cannot be deleted' USING ERRCODE='55000';
  END IF;
  IF OLD.consumed_stop_id IS NOT NULL
    OR NEW.consumed_stop_id IS NULL OR NEW.consumed_at IS NULL
    OR (to_jsonb(NEW)-ARRAY['consumed_stop_id','consumed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['consumed_stop_id','consumed_at']) THEN
    RAISE EXCEPTION 'Advertising stop review binding is immutable and consumed once' USING ERRCODE='55000';
  END IF;
  NEW.consumed_at=clock_timestamp();
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE FUNCTION public.advertising_guard_stop_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN
    RAISE EXCEPTION 'Advertising stop intents cannot be deleted' USING ERRCODE='55000';
  END IF;
  IF NEW.fence<OLD.fence
    OR (to_jsonb(NEW)-ARRAY['state','fence','lease_owner','lease_expires_at','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','fence','lease_owner','lease_expires_at','updated_at']) THEN
    RAISE EXCEPTION 'Advertising stop intent binding is immutable' USING ERRCODE='55000';
  END IF;
  NEW.updated_at=clock_timestamp();
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER advertising_stop_reviews_immutable BEFORE UPDATE OR DELETE ON advertising_stop_reviews FOR EACH ROW EXECUTE FUNCTION public.advertising_guard_stop_review();
CREATE TRIGGER advertising_stop_reviews_no_truncate BEFORE TRUNCATE ON advertising_stop_reviews FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_stop_intents_immutable BEFORE UPDATE OR DELETE ON advertising_stop_intents FOR EACH ROW EXECUTE FUNCTION public.advertising_guard_stop_intent();
CREATE TRIGGER advertising_stop_intents_no_truncate BEFORE TRUNCATE ON advertising_stop_intents FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_stop_requests_immutable BEFORE UPDATE OR DELETE ON advertising_stop_requests FOR EACH ROW EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_stop_requests_no_truncate BEFORE TRUNCATE ON advertising_stop_requests FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_dispatch_reservations_immutable BEFORE UPDATE OR DELETE ON advertising_dispatch_reservations FOR EACH ROW EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_dispatch_reservations_no_truncate BEFORE TRUNCATE ON advertising_dispatch_reservations FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_dispatch_terminal_receipts_immutable BEFORE UPDATE OR DELETE ON advertising_dispatch_terminal_receipts FOR EACH ROW EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_dispatch_terminal_receipts_no_truncate BEFORE TRUNCATE ON advertising_dispatch_terminal_receipts FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_stop_observations_immutable BEFORE UPDATE OR DELETE ON advertising_stop_observations FOR EACH ROW EXECUTE FUNCTION public.advertising_preserve_stop_fact();
CREATE TRIGGER advertising_stop_observations_no_truncate BEFORE TRUNCATE ON advertising_stop_observations FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_stop_fact();
-- This unregistered proposal is not an applied/native acceptance receipt.

