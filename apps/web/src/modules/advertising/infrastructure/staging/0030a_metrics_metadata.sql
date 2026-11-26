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
