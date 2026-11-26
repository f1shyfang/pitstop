-- Operational scan progress only. This row grants no OAuth or quota authority.
CREATE TABLE publishing_oauth_expiry_progress (
  worker_key varchar(40) PRIMARY KEY,
  version bigint NOT NULL DEFAULT 1,
  cycle_cutoff_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  after_expires_at timestamptz,
  after_flow_id uuid,
  lease_token uuid,
  lease_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT publishing_oauth_expiry_progress_key_ck CHECK (worker_key='pilot_publishing_connection_v1'),
  CONSTRAINT publishing_oauth_expiry_progress_version_ck CHECK (version BETWEEN 1 AND 9000000000000000),
  CONSTRAINT publishing_oauth_expiry_progress_cursor_ck CHECK (
    (after_expires_at IS NULL)=(after_flow_id IS NULL)
    AND (after_expires_at IS NULL OR (isfinite(after_expires_at) AND after_expires_at<=cycle_cutoff_at))
  ),
  CONSTRAINT publishing_oauth_expiry_progress_lease_ck CHECK (
    (lease_token IS NULL)=(lease_expires_at IS NULL)
    AND (lease_expires_at IS NULL OR (isfinite(lease_expires_at) AND lease_expires_at>updated_at AND lease_expires_at<=updated_at+interval '31 seconds'))
  ),
  CONSTRAINT publishing_oauth_expiry_progress_time_ck CHECK (
    isfinite(cycle_cutoff_at) AND isfinite(updated_at) AND cycle_cutoff_at<=updated_at
  ),
  CONSTRAINT publishing_oauth_expiry_progress_after_flow_fk FOREIGN KEY(after_flow_id)
    REFERENCES publishing_connections_oauth(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX publishing_pilot_expiry_scan_idx ON publishing_connections_oauth(expires_at,id)
  WHERE pilot_protocol='pilot_publishing_connection_v1' AND status IN ('pending','selecting');
