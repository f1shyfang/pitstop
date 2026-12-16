-- Registered0030: explicit Metrics owner binding and read-only account metadata.
CREATE TABLE advertising_metrics_metadata_evidence (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL,
 account_id uuid NOT NULL,
 account_revision bigint NOT NULL,
 connection_id uuid NOT NULL,
 connection_revision bigint NOT NULL,
 connection_subject_hash text NOT NULL,
 initiator_user_id uuid NOT NULL,
 credential_fingerprint text NOT NULL,
 external_account_id text NOT NULL,
 api_version text NOT NULL,
 availability text NOT NULL,
 reason text,
 http_status integer NOT NULL,
 provider_status integer,
 reporting_time_zone text,
 currency text,
 response_hash text NOT NULL,
 audit_id uuid NOT NULL,
 verified_at timestamptz NOT NULL,
 creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
 CONSTRAINT ads_metrics_metadata_current_uq UNIQUE(workspace_id,account_id,account_revision),
 CONSTRAINT ads_metrics_metadata_audit_uq UNIQUE(audit_id),
 CONSTRAINT ads_metrics_metadata_bounds_ck CHECK ((account_revision BETWEEN 2 AND 9000000000000000 AND connection_revision BETWEEN 1 AND 9000000000000000 AND connection_subject_hash ~ '^[0-9a-f]{64}$' AND credential_fingerprint ~ '^[0-9a-f]{64}$' AND response_hash ~ '^[0-9a-f]{64}$' AND external_account_id ~ '^(act_)?[0-9]+$' AND api_version='v26.0') IS TRUE),
 CONSTRAINT ads_metrics_metadata_state_ck CHECK (((availability='available' AND reason IS NULL AND http_status=200 AND provider_status=1 AND length(reporting_time_zone) BETWEEN 1 AND 128 AND reporting_time_zone ~ '^[A-Za-z][A-Za-z0-9._+-]*(/[A-Za-z0-9._+-]+)*$' AND currency ~ '^[A-Z]{3}$') OR (availability='unavailable' AND reason='account_unavailable' AND http_status=200 AND provider_status>=0 AND provider_status<>1 AND length(reporting_time_zone) BETWEEN 1 AND 128 AND reporting_time_zone ~ '^[A-Za-z][A-Za-z0-9._+-]*(/[A-Za-z0-9._+-]+)*$' AND currency ~ '^[A-Z]{3}$') OR (availability='unavailable' AND reason='provider_rejected' AND http_status IN(401,403) AND provider_status IS NULL AND reporting_time_zone IS NULL AND currency IS NULL)) IS TRUE),
 CONSTRAINT ads_metrics_metadata_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT,
 CONSTRAINT ads_metrics_metadata_account_fk FOREIGN KEY(workspace_id,account_id) REFERENCES advertising_accounts(workspace_id,id) ON DELETE RESTRICT,
 CONSTRAINT ads_metrics_metadata_connection_fk FOREIGN KEY(workspace_id,connection_id) REFERENCES advertising_connections(workspace_id,id) ON DELETE RESTRICT,
 CONSTRAINT ads_metrics_metadata_initiator_fk FOREIGN KEY(initiator_user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT ads_metrics_metadata_audit_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE FUNCTION ads_metrics_metadata_admission_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.creation_transaction_id<>txid_current() OR NEW.verified_at>clock_timestamp() OR NEW.verified_at<transaction_timestamp()-interval '1 second' OR NOT EXISTS(
  SELECT 1 FROM advertising_accounts a
  JOIN advertising_connections c ON c.workspace_id=a.workspace_id AND c.id=a.connection_id
  JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id::text=c.secret_ref AND v.provider='meta' AND v.purpose='advertising'
  JOIN identity_workspaces w ON w.id=a.workspace_id
  JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id
  JOIN identity_audit_events x ON x.id=NEW.audit_id AND x.workspace_id=w.id
  WHERE a.workspace_id=NEW.workspace_id AND a.id=NEW.account_id AND a.account_revision+1=NEW.account_revision
   AND a.connection_id=NEW.connection_id AND c.connection_revision=NEW.connection_revision
   AND NEW.connection_subject_hash=encode(digest(c.provider_connection_subject,'sha256'),'hex')
   AND v.revoked_at IS NULL AND (v.expires_at IS NULL OR v.expires_at>clock_timestamp())
   AND NEW.credential_fingerprint=encode(digest(convert_to(replace(jsonb_build_array('credential-metadata-v1',v.workspace_id,v.id,v.provider,v.purpose,v.subject_ref,v.key_id,v.payload_version,v.revision,to_char(v.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),to_char(v.revoked_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text,', ',','),'UTF8'),'sha256'),'hex')
   AND a.external_account_id=NEW.external_account_id AND a.state IN('connected','error') AND c.state='connected' AND c.revoked_at IS NULL
   AND w.owner_user_id=NEW.initiator_user_id AND x.actor_kind='user' AND x.actor_user_id=NEW.initiator_user_id
   AND x.action='advertising.metrics.metadata_refreshed' AND x.target_type='account' AND x.target_id=a.id::text
   AND x.metadata=jsonb_build_object('evidence_id',NEW.id)
 ) THEN RAISE EXCEPTION 'Invalid readonly Metrics metadata admission' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER ads_metrics_metadata_admission_guard BEFORE INSERT ON advertising_metrics_metadata_evidence FOR EACH ROW EXECUTE FUNCTION ads_metrics_metadata_admission_guard();
--> statement-breakpoint
CREATE FUNCTION ads_metrics_metadata_completion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM advertising_accounts a WHERE a.workspace_id=NEW.workspace_id AND a.id=NEW.account_id AND a.account_revision=NEW.account_revision AND a.connection_id=NEW.connection_id) THEN RAISE EXCEPTION 'Readonly Metrics metadata account revision mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ads_metrics_metadata_completion_guard AFTER INSERT ON advertising_metrics_metadata_evidence DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ads_metrics_metadata_completion_guard();
--> statement-breakpoint
CREATE FUNCTION ads_metrics_metadata_immutable_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Permanent readonly Metrics metadata evidence' USING ERRCODE='55000'; END $$;
--> statement-breakpoint
CREATE TRIGGER ads_metrics_metadata_immutable_guard BEFORE UPDATE OR DELETE ON advertising_metrics_metadata_evidence FOR EACH ROW EXECUTE FUNCTION ads_metrics_metadata_immutable_guard();
--> statement-breakpoint
CREATE TRIGGER ads_metrics_metadata_truncate_guard BEFORE TRUNCATE ON advertising_metrics_metadata_evidence FOR EACH STATEMENT EXECUTE FUNCTION ads_metrics_metadata_immutable_guard();

--> statement-breakpoint
ALTER TABLE performance_sources ADD COLUMN metrics_configuration_version bigint NOT NULL DEFAULT 0,
 ADD COLUMN current_metrics_configuration_revision bigint,
 ADD CONSTRAINT performance_sources_metrics_version_check CHECK (metrics_configuration_version >= 0 AND (current_metrics_configuration_revision IS NULL OR current_metrics_configuration_revision = metrics_configuration_version));

CREATE TABLE performance_metrics_configurations (
 workspace_id uuid NOT NULL,
 source_id uuid NOT NULL,
 revision bigint NOT NULL CHECK (revision > 0 AND revision <= 9007199254740991),
 state varchar(16) NOT NULL CHECK (state IN ('active','disabled')),
 provider varchar(32) NOT NULL,
 upstream_kind varchar(32) NOT NULL,
 upstream_account_id uuid NOT NULL,
 external_account_id varchar(255) NOT NULL CHECK (length(external_account_id)>0),
 upstream_binding_revision varchar(255) NOT NULL CONSTRAINT performance_metrics_configurations_binding_revision_ck CHECK (length(upstream_binding_revision)>0),
 protocol varchar(32) NOT NULL,
 definition_version varchar(100) NOT NULL CHECK (length(definition_version)>0),
 metadata jsonb NOT NULL,
 api_version varchar(32),
 reporting_time_zone varchar(128),
 configured_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,source_id,revision),
 CONSTRAINT performance_metrics_configurations_binding_key UNIQUE(workspace_id,source_id,revision,upstream_binding_revision),
 FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
 CONSTRAINT performance_metrics_configurations_protocol_check CHECK (((provider='youtube' AND upstream_kind='publishing_social' AND protocol='youtube_analytics_v2' AND api_version IS NULL AND reporting_time_zone IS NULL AND metadata='{"authority":"protocol","evidenceRevision":"youtube-analytics-v2"}'::jsonb AND definition_version='youtube-analytics-v2-channel-day-v1') OR (provider='meta' AND upstream_kind='advertising' AND protocol='meta_ads_insights' AND api_version='v26.0' AND length(reporting_time_zone)>0 AND reporting_time_zone ~ '^[A-Za-z][A-Za-z0-9._+-]*(/[A-Za-z0-9._+-]+)*$' AND definition_version='meta-marketing-insights-account-day-v1' AND jsonb_typeof(metadata)='object' AND metadata->>'authority'='meta_ad_account' AND length(metadata->>'verifiedAt')>0 AND length(metadata->>'evidenceRevision')>0 AND metadata-ARRAY['authority','verifiedAt','evidenceRevision']='{}'::jsonb)) IS TRUE)
);
ALTER TABLE performance_sources ADD CONSTRAINT performance_sources_current_metrics_configuration_fkey FOREIGN KEY(workspace_id,id,current_metrics_configuration_revision) REFERENCES performance_metrics_configurations(workspace_id,source_id,revision);

CREATE TABLE performance_metrics_configuration_receipts (
 workspace_id uuid NOT NULL,
 actor_id varchar(200) NOT NULL,
 request_key varchar(200) NOT NULL,
 command_hash char(64) NOT NULL CHECK(command_hash ~ '^[0-9a-f]{64}$'),
 source_id uuid NOT NULL,
 result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT (now()+interval '374 days'),
 PRIMARY KEY(workspace_id,actor_id,request_key),
 CONSTRAINT performance_metrics_configuration_receipts_source_fk FOREIGN KEY(workspace_id,source_id) REFERENCES performance_sources(workspace_id,id) ON DELETE CASCADE,
 CHECK(expires_at>=created_at+interval '374 days')
);
CREATE INDEX performance_metrics_configuration_receipts_expiry_idx ON performance_metrics_configuration_receipts(expires_at);

ALTER TABLE performance_sync_runs ADD COLUMN configuration_revision bigint,
 ADD COLUMN upstream_binding_revision varchar(255),
 ADD CONSTRAINT performance_sync_runs_configuration_pair_check CHECK ((configuration_revision IS NULL)=(upstream_binding_revision IS NULL)),
 ADD CONSTRAINT performance_sync_runs_configuration_fkey FOREIGN KEY(workspace_id,source_id,configuration_revision,upstream_binding_revision) REFERENCES performance_metrics_configurations(workspace_id,source_id,revision,upstream_binding_revision),
 ADD CONSTRAINT performance_sync_runs_configuration_identity_key UNIQUE(workspace_id,source_id,configuration_revision,id);
ALTER TABLE performance_metric_revisions ADD COLUMN configuration_revision bigint,
 ADD COLUMN sync_run_id uuid,
 ADD CONSTRAINT performance_metric_revisions_configuration_pair_check CHECK ((configuration_revision IS NULL)=(sync_run_id IS NULL)),
 ADD CONSTRAINT performance_metric_revisions_configuration_run_fkey FOREIGN KEY(workspace_id,source_id,configuration_revision,sync_run_id) REFERENCES performance_sync_runs(workspace_id,source_id,configuration_revision,id);
ALTER TABLE performance_coverage_segments ADD COLUMN configuration_revision bigint,
 ADD COLUMN sync_run_id uuid,
 ADD CONSTRAINT performance_coverage_segments_configuration_pair_check CHECK ((configuration_revision IS NULL)=(sync_run_id IS NULL)),
 ADD CONSTRAINT performance_coverage_segments_configuration_run_fkey FOREIGN KEY(workspace_id,source_id,configuration_revision,sync_run_id) REFERENCES performance_sync_runs(workspace_id,source_id,configuration_revision,id);
ALTER TABLE performance_sync_coverage_staging ADD COLUMN configuration_revision bigint,
 ADD CONSTRAINT performance_sync_coverage_staging_configuration_run_fkey FOREIGN KEY(workspace_id,source_id,configuration_revision,run_id) REFERENCES performance_sync_runs(workspace_id,source_id,configuration_revision,id);

CREATE FUNCTION performance_metrics_configuration_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'metrics history cannot be truncated' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN
  IF EXISTS(SELECT 1 FROM performance_sources s WHERE s.workspace_id=OLD.workspace_id AND s.id=OLD.source_id) THEN RAISE EXCEPTION 'metrics configuration is immutable' USING ERRCODE='23514'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'metrics configuration is immutable' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS (SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id WHERE w.id=NEW.workspace_id AND w.owner_user_id=NEW.configured_by) THEN
  RAISE EXCEPTION 'metrics configuration requires current owner' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM performance_sources s WHERE s.workspace_id=NEW.workspace_id AND s.id=NEW.source_id AND s.metrics_configuration_version+1=NEW.revision AND s.provider=NEW.provider) THEN RAISE EXCEPTION 'metrics successor version mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM performance_metrics_configurations c WHERE c.workspace_id=NEW.workspace_id AND c.source_id=NEW.source_id AND (c.provider,c.upstream_kind,c.upstream_account_id,c.external_account_id,c.protocol) IS DISTINCT FROM (NEW.provider,NEW.upstream_kind,NEW.upstream_account_id,NEW.external_account_id,NEW.protocol)) THEN
  RAISE EXCEPTION 'metrics source identity is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER performance_metrics_configuration_guard BEFORE INSERT OR UPDATE OR DELETE ON performance_metrics_configurations FOR EACH ROW EXECUTE FUNCTION performance_metrics_configuration_guard();

CREATE FUNCTION performance_metrics_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.metrics_configuration_version<OLD.metrics_configuration_version OR (NEW.current_metrics_configuration_revision IS DISTINCT FROM OLD.current_metrics_configuration_revision AND NEW.metrics_configuration_version<>OLD.metrics_configuration_version+1) OR (NEW.metrics_configuration_version<>OLD.metrics_configuration_version AND NEW.metrics_configuration_version<>OLD.metrics_configuration_version+1) THEN
  RAISE EXCEPTION 'metrics configuration version must advance once' USING ERRCODE='23514';
 END IF;
 IF OLD.current_metrics_configuration_revision IS NOT NULL AND NEW.current_metrics_configuration_revision IS NULL THEN RAISE EXCEPTION 'metrics configuration cannot be erased' USING ERRCODE='23514'; END IF;
 IF NEW.current_metrics_configuration_revision IS NOT NULL AND NOT EXISTS(SELECT 1 FROM performance_metrics_configurations c WHERE c.workspace_id=NEW.workspace_id AND c.source_id=NEW.id AND c.revision=NEW.current_metrics_configuration_revision AND c.state=NEW.state AND c.provider=NEW.provider AND c.upstream_account_id=NEW.upstream_account_id AND c.definition_version=NEW.metric_definition_version) THEN
  RAISE EXCEPTION 'metrics configuration pointer mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER performance_metrics_source_guard BEFORE UPDATE ON performance_sources FOR EACH ROW EXECUTE FUNCTION performance_metrics_source_guard();

CREATE FUNCTION performance_metrics_run_pin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.workspace_id,NEW.source_id,NEW.configuration_revision,NEW.upstream_binding_revision) IS DISTINCT FROM (OLD.workspace_id,OLD.source_id,OLD.configuration_revision,OLD.upstream_binding_revision) THEN RAISE EXCEPTION 'metrics run pin is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER performance_metrics_run_pin_guard BEFORE UPDATE ON performance_sync_runs FOR EACH ROW EXECUTE FUNCTION performance_metrics_run_pin_guard();
CREATE FUNCTION performance_metrics_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'metrics history cannot be truncated' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN
  IF OLD.expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM performance_sources s WHERE s.workspace_id=OLD.workspace_id AND s.id=OLD.source_id) THEN RAISE EXCEPTION 'metrics configuration receipt must be retained' USING ERRCODE='23514'; END IF;
  RETURN OLD;
 END IF;
 RAISE EXCEPTION 'metrics configuration receipt is immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER performance_metrics_receipt_guard BEFORE UPDATE OR DELETE ON performance_metrics_configuration_receipts FOR EACH ROW EXECUTE FUNCTION performance_metrics_receipt_guard();

CREATE FUNCTION performance_metrics_staging_pin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM performance_sync_runs r WHERE r.workspace_id=NEW.workspace_id AND r.id=NEW.run_id AND r.source_id=NEW.source_id AND r.configuration_revision IS NOT DISTINCT FROM NEW.configuration_revision) THEN RAISE EXCEPTION 'Metrics staging run pin mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER performance_metrics_staging_pin_guard BEFORE INSERT OR UPDATE ON performance_sync_coverage_staging FOR EACH ROW EXECUTE FUNCTION performance_metrics_staging_pin_guard();
CREATE FUNCTION performance_metrics_head_pin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM performance_metric_revisions r JOIN performance_sources s ON s.workspace_id=r.workspace_id AND s.id=r.source_id WHERE r.workspace_id=NEW.workspace_id AND r.id=NEW.revision_id AND r.source_id=NEW.source_id AND r.logical_key=NEW.logical_key AND r.revision_order=NEW.revision_order AND r.configuration_revision IS NOT DISTINCT FROM s.current_metrics_configuration_revision) THEN RAISE EXCEPTION 'Metrics head configuration pin mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER performance_metrics_head_pin_guard BEFORE INSERT OR UPDATE ON performance_metric_heads FOR EACH ROW EXECUTE FUNCTION performance_metrics_head_pin_guard();
CREATE FUNCTION performance_metrics_coverage_pin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM performance_sources s WHERE s.workspace_id=NEW.workspace_id AND s.id=NEW.source_id AND s.current_metrics_configuration_revision IS NOT DISTINCT FROM NEW.configuration_revision) THEN RAISE EXCEPTION 'Metrics coverage configuration pin mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER performance_metrics_coverage_pin_guard BEFORE INSERT OR UPDATE ON performance_coverage_segments FOR EACH ROW EXECUTE FUNCTION performance_metrics_coverage_pin_guard();

CREATE TRIGGER performance_metrics_configuration_truncate_guard BEFORE TRUNCATE ON performance_metrics_configurations FOR EACH STATEMENT EXECUTE FUNCTION performance_metrics_configuration_guard();
CREATE TRIGGER performance_metrics_receipt_truncate_guard BEFORE TRUNCATE ON performance_metrics_configuration_receipts FOR EACH STATEMENT EXECUTE FUNCTION performance_metrics_receipt_guard();
