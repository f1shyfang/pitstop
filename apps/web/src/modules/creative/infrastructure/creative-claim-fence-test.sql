-- Partial compatibility overlay for legacy repository fixtures that stop at
-- 0006_creative.sql. It supplies the claim, evidence, and nullable Pilot
-- funding fields used by current repository queries. Canonical migration
-- acceptance runs separately.
ALTER TABLE creative_quotes
  ADD COLUMN generation_funding_protocol text,
  ADD COLUMN pilot_grant_id uuid,
  ADD COLUMN pilot_policy_version varchar(80),
  ADD COLUMN pilot_policy_hash varchar(64);
ALTER TABLE creative_jobs
  ADD COLUMN claim_fence bigint NOT NULL DEFAULT 0 CHECK (claim_fence >= 0),
  ADD COLUMN pilot_action_operation_id uuid;
CREATE TABLE creative_generation_receipts (
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  receipt_type varchar(32) NOT NULL,
  claim_fence bigint NOT NULL,
  provider_key varchar(80),
  provider_client_ref text,
  provider_external_id text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
);
