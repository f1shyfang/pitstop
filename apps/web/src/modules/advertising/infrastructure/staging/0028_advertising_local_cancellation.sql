-- Candidate only; root owns canonical allocation and genuine CLI metadata.
-- Generation1 backfills local concurrency metadata, never remote stop evidence.
ALTER TABLE advertising_campaigns
  ADD COLUMN intent_generation bigint NOT NULL DEFAULT 1,
  ADD COLUMN cancellation_state varchar(24) NOT NULL DEFAULT 'none',
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN remote_stop_required boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT advertising_campaigns_intent_generation_ck CHECK (intent_generation BETWEEN 1 AND 9000000000000000),
  ADD CONSTRAINT advertising_campaigns_cancellation_ck CHECK (
    (cancellation_state='none' AND cancelled_at IS NULL AND NOT remote_stop_required)
    OR (cancellation_state='local_cancelled' AND cancelled_at IS NOT NULL)
  );
--> statement-breakpoint
ALTER TABLE advertising_reviews ADD COLUMN intent_generation bigint NOT NULL DEFAULT 1,
  ADD CONSTRAINT advertising_reviews_intent_generation_ck CHECK (intent_generation BETWEEN 1 AND 9000000000000000);
--> statement-breakpoint
ALTER TABLE advertising_operations ADD COLUMN intent_generation bigint NOT NULL DEFAULT 1,
  ADD CONSTRAINT advertising_operations_intent_generation_ck CHECK (intent_generation BETWEEN 1 AND 9000000000000000);
--> statement-breakpoint
CREATE TABLE advertising_local_cancellations (
  id uuid DEFAULT gen_random_uuid() NOT NULL CONSTRAINT advertising_local_cancellations_pkey PRIMARY KEY,
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  expected_revision bigint NOT NULL,
  expected_intent_generation bigint NOT NULL,
  revision bigint NOT NULL,
  intent_generation bigint NOT NULL,
  remote_stop_required boolean NOT NULL,
  audit_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT advertising_local_cancellations_campaign_uq UNIQUE(workspace_id,campaign_id),
  CONSTRAINT advertising_local_cancellations_scope_uq UNIQUE(id,workspace_id,campaign_id),
  CONSTRAINT advertising_local_cancellations_version_ck CHECK (
    expected_revision BETWEEN 1 AND 8999999999999999 AND revision=expected_revision+1
    AND expected_intent_generation BETWEEN 1 AND 8999999999999999 AND intent_generation=expected_intent_generation+1
  ),
  CONSTRAINT advertising_local_cancellations_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT,
  CONSTRAINT advertising_local_cancellations_campaign_fk FOREIGN KEY(workspace_id,campaign_id) REFERENCES advertising_campaigns(workspace_id,id) ON DELETE RESTRICT,
  CONSTRAINT advertising_local_cancellations_actor_fk FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT advertising_local_cancellations_audit_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE advertising_cancel_requests (
  id uuid DEFAULT gen_random_uuid() NOT NULL CONSTRAINT advertising_cancel_requests_pkey PRIMARY KEY,
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  request_key varchar(128) NOT NULL,
  request_hash varchar(64) NOT NULL,
  cancellation_id uuid NOT NULL,
  audit_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT advertising_cancel_requests_key_uq UNIQUE(workspace_id,actor_id,request_key),
  CONSTRAINT advertising_cancel_requests_key_ck CHECK(length(request_key) BETWEEN 16 AND 128 AND request_key !~ '[^!-~]'),
  CONSTRAINT advertising_cancel_requests_hash_ck CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  CONSTRAINT advertising_cancel_requests_cancellation_fk FOREIGN KEY(cancellation_id,workspace_id,campaign_id) REFERENCES advertising_local_cancellations(id,workspace_id,campaign_id) ON DELETE RESTRICT,
  CONSTRAINT advertising_cancel_requests_actor_fk FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT advertising_cancel_requests_audit_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE FUNCTION public.advertising_preserve_local_cancellation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Advertising local cancellation decisions and request bindings are immutable' USING ERRCODE='55000';
END; $$;
--> statement-breakpoint
CREATE TRIGGER advertising_local_cancellations_immutable BEFORE UPDATE OR DELETE ON advertising_local_cancellations
FOR EACH ROW EXECUTE FUNCTION public.advertising_preserve_local_cancellation();
CREATE TRIGGER advertising_local_cancellations_no_truncate BEFORE TRUNCATE ON advertising_local_cancellations
FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_local_cancellation();
CREATE TRIGGER advertising_cancel_requests_immutable BEFORE UPDATE OR DELETE ON advertising_cancel_requests
FOR EACH ROW EXECUTE FUNCTION public.advertising_preserve_local_cancellation();
CREATE TRIGGER advertising_cancel_requests_no_truncate BEFORE TRUNCATE ON advertising_cancel_requests
FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_local_cancellation();
