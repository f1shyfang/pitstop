-- One row is both the durable work item and its single result slot. Owner
-- inputs are reloaded under their guards, never session credentials or prompts.
CREATE TABLE creative_social_text_operations (
  workspace_id uuid NOT NULL REFERENCES identity_workspaces(id),
  actor_id uuid NOT NULL REFERENCES users(id),
  operation_id varchar(200) NOT NULL CHECK (length(operation_id) > 0),
  request jsonb NOT NULL,
  reservation_id text NOT NULL CHECK (length(reservation_id) > 0),
  set_id text,
  state jsonb NOT NULL,
  lease_until bigint,
  result jsonb,
  observations jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (workspace_id, actor_id, operation_id),
  UNIQUE (workspace_id, reservation_id),
  CHECK (request->>'inputHash' ~ '^[0-9a-f]{64}$'),
  CHECK (state->>'id' = operation_id AND state->>'purpose' = request->>'purpose'),
  CHECK ((state->>'version')::integer > 0),
  CHECK (state->>'phase' IN ('queued', 'generating', 'validating',
    'reconciliation_pending', 'completed', 'failed', 'expired', 'cancelled')),
  CHECK (state->>'phase' <> 'completed' OR result IS NOT NULL),
  CHECK (result IS NULL OR CASE request->>'purpose'
    WHEN 'full' THEN jsonb_array_length(result->'variants') IS NOT DISTINCT FROM 3
    WHEN 'refine' THEN jsonb_array_length(result->'variants') IS NOT DISTINCT FROM 1
    WHEN 'validate' THEN result ? 'validation'
    WHEN 'prepare' THEN result ? 'preparation'
    WHEN 'recovery_prepare' THEN result ? 'preparation'
    ELSE false END)
);
--> statement-breakpoint
CREATE UNIQUE INDEX creative_social_text_active_set
  ON creative_social_text_operations (workspace_id, set_id)
  WHERE set_id IS NOT NULL AND state->>'phase' IN
    ('queued', 'generating', 'validating', 'reconciliation_pending');
--> statement-breakpoint
CREATE INDEX creative_social_text_leases
  ON creative_social_text_operations (workspace_id, lease_until)
  WHERE lease_until IS NOT NULL;
