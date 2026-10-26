-- Publishing-side evidence consumed by Billing's owner OAuth capacity path.
-- Existing rows intentionally remain NULL and cannot settle capacity until a
-- real, current-owner reconciliation establishes the missing proof.
ALTER TABLE publishing_connections_oauth
  ADD COLUMN IF NOT EXISTS billing_workspace_key text
    GENERATED ALWAYS AS (workspace_id::text) STORED,
  ADD COLUMN IF NOT EXISTS operation_id uuid,
  ADD COLUMN IF NOT EXISTS reservation_id uuid,
  ADD COLUMN IF NOT EXISTS provider_result_id uuid,
  ADD COLUMN IF NOT EXISTS provider_result_digest text,
  ADD COLUMN IF NOT EXISTS provider_correlation_id text,
  ADD COLUMN IF NOT EXISTS selected_account_id uuid,
  ADD COLUMN IF NOT EXISTS connection_version integer,
  ADD COLUMN IF NOT EXISTS provider_verified_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS publishing_connections_oauth_workspace_id_uq
  ON publishing_connections_oauth(workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS publishing_connections_oauth_operation_uq
  ON publishing_connections_oauth(workspace_id, operation_id);

DO $$ BEGIN
  ALTER TABLE publishing_connections_oauth
    ADD CONSTRAINT publishing_connections_oauth_selected_account_fk
    FOREIGN KEY (workspace_id, selected_account_id)
    REFERENCES publishing_accounts(workspace_id, id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE publishing_accounts
  ADD COLUMN IF NOT EXISTS connection_version integer NOT NULL DEFAULT 1;

DO $$ BEGIN
  ALTER TABLE publishing_accounts
    ADD CONSTRAINT publishing_accounts_connection_version_positive
    CHECK (connection_version > 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE publishing_connections_oauth
    ADD CONSTRAINT publishing_connections_oauth_reservation_fk
    FOREIGN KEY (billing_workspace_key, reservation_id)
    REFERENCES billing_resource_allocations(workspace_id, id);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;


DO $$ BEGIN
  ALTER TABLE publishing_connections_oauth
    ADD CONSTRAINT publishing_connections_oauth_capacity_evidence_check
    CHECK (
      (operation_id IS NULL AND reservation_id IS NULL AND connection_version IS NULL)
      OR
      (operation_id IS NOT NULL AND reservation_id IS NOT NULL AND connection_version > 0)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE publishing_connections_oauth
    ADD CONSTRAINT publishing_connections_oauth_provider_result_check
    CHECK (
      (provider_result_id IS NULL AND provider_result_digest IS NULL AND provider_verified_at IS NULL)
      OR
      (provider_result_id IS NOT NULL
        AND provider_result_digest ~ '^[0-9a-f]{64}$'
        AND provider_verified_at IS NOT NULL)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE publishing_connections_oauth
    ADD CONSTRAINT publishing_connections_oauth_provider_correlation_check
    CHECK (provider_correlation_id IS NULL OR length(provider_correlation_id) BETWEEN 1 AND 256);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
