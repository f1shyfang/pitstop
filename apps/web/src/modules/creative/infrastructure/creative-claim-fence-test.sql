-- Partial compatibility overlay for legacy repository fixtures that stop at
-- 0006_creative.sql. It supplies only the new repository claim/evidence fields
-- the generation repository reads; canonical migration acceptance is separate.
ALTER TABLE creative_jobs
  ADD COLUMN claim_fence bigint NOT NULL DEFAULT 0 CHECK (claim_fence >= 0);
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
