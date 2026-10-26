CREATE EXTENSION IF NOT EXISTS pgcrypto;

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
CREATE INDEX performance_sources_workspace_state_idx ON performance_sources(workspace_id,state);

CREATE TABLE performance_attribution_consent (
  workspace_id uuid PRIMARY KEY, enabled boolean NOT NULL DEFAULT false,
  generation bigint NOT NULL DEFAULT 0, changed_by varchar(200),
  changed_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE performance_consent_jobs (
  workspace_id uuid NOT NULL, generation bigint NOT NULL, job_kind varchar(24) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  fence bigint NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,generation,job_kind),
  CHECK(job_kind IN ('erase_linkage','recompute_attribution')),
  CHECK(status IN ('queued','running','done','blocked'))
);
CREATE INDEX performance_consent_jobs_pending_idx ON performance_consent_jobs(status,next_attempt_at);
CREATE TABLE performance_retention_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL,
  initiator_user_id varchar(200) NOT NULL, run_date date NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  fence bigint NOT NULL DEFAULT 0, lease_until timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,run_date),
  CHECK(status IN ('queued','running','done','blocked'))
);
CREATE INDEX performance_retention_jobs_pending_idx ON performance_retention_jobs(status,next_attempt_at,lease_until);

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
CREATE INDEX performance_metric_revisions_query_idx ON performance_metric_revisions(workspace_id,source_id,metric,interval_start,interval_end);

CREATE TABLE performance_metric_heads (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, logical_key varchar(300) NOT NULL,
  revision_id uuid NOT NULL, revision_order bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,logical_key),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,revision_id) REFERENCES performance_metric_revisions(workspace_id,id)
);

CREATE TABLE performance_coverage_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  metric varchar(80) NOT NULL, definition_version varchar(100) NOT NULL,
  dimensions_hash char(64) NOT NULL, interval_start timestamptz NOT NULL, interval_end timestamptz NOT NULL,
  revision_epoch bigint NOT NULL, verified_at timestamptz NOT NULL, complete boolean NOT NULL,
  baseline_available boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id), CHECK(interval_end > interval_start)
);
CREATE INDEX performance_coverage_query_idx ON performance_coverage_segments(workspace_id,source_id,metric,interval_start,interval_end,verified_at);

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
CREATE INDEX performance_sync_pending_idx ON performance_sync_runs(workspace_id,status,next_attempt_at,lease_until);
CREATE UNIQUE INDEX performance_sync_active_range_unique ON performance_sync_runs(workspace_id,source_id,range_start,range_end) WHERE status IN ('queued','running');
CREATE TABLE performance_sync_coverage_staging (
  workspace_id uuid NOT NULL, run_id uuid NOT NULL, source_id uuid NOT NULL,
  metric varchar(80) NOT NULL, definition_version varchar(100) NOT NULL, dimensions_hash char(64) NOT NULL,
  interval_start timestamptz NOT NULL, interval_end timestamptz NOT NULL, complete boolean NOT NULL,
  baseline_available boolean NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(),received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,run_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end),
  FOREIGN KEY(workspace_id,run_id) REFERENCES performance_sync_runs(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE
);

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
CREATE INDEX performance_conversion_time_idx ON performance_conversion_revisions(workspace_id,occurred_at,source_id);

CREATE TABLE performance_conversion_heads (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, source_event_id varchar(200) NOT NULL,
  revision_id uuid NOT NULL, revision bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,revision_id) REFERENCES performance_conversion_revisions(workspace_id,id)
);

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

CREATE TABLE performance_token_history_epochs (
  workspace_id uuid NOT NULL, namespace_id uuid NOT NULL, token_hash char(64) NOT NULL,
  epoch bigint NOT NULL DEFAULT 0, consent_generation bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,namespace_id,token_hash)
);
CREATE TABLE performance_touchpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, source_id uuid NOT NULL,
  source_event_id varchar(200) NOT NULL, revision bigint NOT NULL, payload_hash char(64) NOT NULL,
  namespace_id uuid NOT NULL, token_hash char(64) NOT NULL,
  placement_id uuid NOT NULL, clicked_at timestamptz NOT NULL, consent_generation bigint NOT NULL,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  UNIQUE(workspace_id,id), UNIQUE(workspace_id,source_id,source_event_id)
);
CREATE INDEX performance_touchpoint_lookup_idx ON performance_touchpoints(workspace_id,namespace_id,token_hash,clicked_at DESC,id);
CREATE TABLE performance_history_coverage (
  workspace_id uuid NOT NULL, namespace_id uuid NOT NULL, token_hash char(64) NOT NULL,
  interval_start timestamptz NOT NULL, interval_end timestamptz NOT NULL,
  closed_through timestamptz NOT NULL, complete boolean NOT NULL, purged_gap boolean NOT NULL DEFAULT false,
  verified_at timestamptz NOT NULL, epoch bigint NOT NULL,
  PRIMARY KEY(workspace_id,namespace_id,token_hash,interval_start,interval_end),
  FOREIGN KEY(workspace_id,namespace_id,token_hash) REFERENCES performance_token_history_epochs(workspace_id,namespace_id,token_hash)
);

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
CREATE TABLE performance_attribution_heads (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, source_event_id varchar(200) NOT NULL,
  result_id uuid NOT NULL, calculation_version bigint NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,source_id,source_event_id) REFERENCES performance_conversion_heads(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,result_id) REFERENCES performance_attribution_results(workspace_id,id)
);
CREATE TABLE performance_attribution_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, namespace_id uuid,
  initiator_user_id varchar(200) NOT NULL, token_hash char(64), source_id uuid NOT NULL, source_event_id varchar(200) NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  fence bigint NOT NULL DEFAULT 0, lease_until timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,source_id,source_event_id),
  FOREIGN KEY(workspace_id,source_id,source_event_id) REFERENCES performance_conversion_heads(workspace_id,source_id,source_event_id),
  CHECK(state IN ('queued','running','done','blocked'))
);
CREATE INDEX performance_attribution_jobs_pending_idx ON performance_attribution_jobs(workspace_id,state,next_attempt_at);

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
CREATE INDEX performance_learnings_recent_idx ON performance_learnings(workspace_id,computed_at DESC,status);
CREATE TABLE performance_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL, learning_id uuid NOT NULL,
  state varchar(16) NOT NULL DEFAULT 'proposed', version integer NOT NULL DEFAULT 1,
  actor_id varchar(200) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id), FOREIGN KEY(workspace_id,learning_id) REFERENCES performance_learnings(workspace_id,id),
  CHECK(state IN ('proposed','accepted','dismissed','handed_off','blocked'))
);
CREATE INDEX performance_decisions_recent_idx ON performance_decisions(workspace_id,updated_at DESC,state);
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
CREATE INDEX performance_handoff_pending_idx ON performance_handoff_outbox(workspace_id,status,lease_until);
CREATE TABLE performance_request_keys (
  workspace_id uuid NOT NULL, actor_id varchar(200) NOT NULL, operation varchar(80) NOT NULL,
  idempotency_key varchar(200) NOT NULL, payload_hash char(64) NOT NULL,
  result jsonb, status varchar(16) NOT NULL DEFAULT 'pending', expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,actor_id,operation,idempotency_key),
  CHECK(status IN ('pending','committed','failed'))
);
CREATE TABLE performance_source_import_nonces (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, nonce varchar(128) NOT NULL,
  operation varchar(24) NOT NULL, request_hash char(64) NOT NULL,
  idempotency_key varchar(200) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,source_id,nonce),
  FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
  CHECK(operation IN ('conversions','touchpoints','adjustments'))
);
CREATE INDEX performance_source_import_nonces_created_idx ON performance_source_import_nonces(workspace_id,created_at);
