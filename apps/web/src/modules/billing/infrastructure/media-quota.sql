-- Reservation records reference the existing billing_occupancy storage_bytes meter.
-- The occupancy table is the single source for used/reserved storage projections and admission.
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
CREATE INDEX billing_media_quota_reservations_actor_idx
  ON billing_media_quota_reservations(workspace_id, actor_id, created_at);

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
