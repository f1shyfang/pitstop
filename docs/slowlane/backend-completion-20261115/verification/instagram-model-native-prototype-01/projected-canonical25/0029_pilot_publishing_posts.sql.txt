-- Registered0029: genuine pilot publication proof. No commercial subscription or second allowance.
CREATE TABLE publishing_pilot_post_operations (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  protocol text NOT NULL DEFAULT 'pilot_publishing_post_v1',
  placement_id uuid NOT NULL,
  placement_revision integer NOT NULL,
  job_id uuid NOT NULL,
  initiator_user_id uuid NOT NULL,
  account_id uuid NOT NULL,
  account_revision bigint NOT NULL,
  provider_subject text NOT NULL,
  credential_id uuid NOT NULL,
  snapshot_digest text NOT NULL,
  grant_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  intent_hash text NOT NULL,
  policy_hash text NOT NULL,
  audit_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'ready',
  next_offset bigint NOT NULL DEFAULT 0,
  current_phase_id uuid,
  final_outcome_id uuid,
  remote_id text,
  sealed_session bytea,
  session_key_id text,
  observer_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT publishing_post_operation_protocol_ck CHECK ((protocol='pilot_publishing_post_v1') IS TRUE),
  CONSTRAINT publishing_post_operation_bounds_ck CHECK ((placement_revision>=1 AND account_revision>=1 AND account_revision<=9000000000000000 AND version>=1 AND version<=9000000000000000 AND next_offset>=0 AND next_offset<=52428800) IS TRUE),
  CONSTRAINT publishing_post_operation_digest_ck CHECK ((snapshot_digest ~ '^[a-f0-9]{64}$' AND intent_hash ~ '^[a-f0-9]{64}$' AND policy_hash ~ '^[a-f0-9]{64}$') IS TRUE),
  CONSTRAINT publishing_post_operation_state_ck CHECK ((state IN ('ready','dispatched','unknown','published','failed','cancelled') AND ((state IN ('published','failed','cancelled'))=(final_outcome_id IS NOT NULL))) IS TRUE),
  CONSTRAINT publishing_post_operation_session_ck CHECK (((sealed_session IS NULL AND session_key_id IS NULL) OR (sealed_session IS NOT NULL AND octet_length(sealed_session) BETWEEN 29 AND 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$')) IS TRUE),
  CONSTRAINT publishing_post_operation_remote_ck CHECK ((remote_id IS NULL OR length(remote_id) BETWEEN 1 AND 256) IS TRUE),
  CONSTRAINT publishing_post_operation_pk PRIMARY KEY(id),
  CONSTRAINT publishing_post_operation_tenant_unique UNIQUE(workspace_id,id),
  CONSTRAINT publishing_post_operation_revision_unique UNIQUE(workspace_id,placement_id,placement_revision),
  CONSTRAINT publishing_post_operation_job_unique UNIQUE(job_id),
  CONSTRAINT publishing_post_operation_reservation_unique UNIQUE(reservation_id)
);
--> statement-breakpoint
CREATE TABLE publishing_pilot_post_phases (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  ordinal integer NOT NULL,
  operation_version bigint NOT NULL,
  job_fence bigint NOT NULL,
  kind text NOT NULL,
  request_digest text NOT NULL,
  start_offset bigint NOT NULL,
  actor_user_id uuid NOT NULL,
  recovery_evidence_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT publishing_post_phase_bounds_ck CHECK ((ordinal BETWEEN 1 AND 100 AND operation_version BETWEEN 2 AND 9000000000000000 AND job_fence BETWEEN 1 AND 9000000000000000 AND start_offset BETWEEN 0 AND 52428800) IS TRUE),
  CONSTRAINT publishing_post_phase_kind_ck CHECK ((kind IN ('initialize','upload','probe','verify','recover') AND request_digest ~ '^[a-f0-9]{64}$' AND ((kind='recover')=(recovery_evidence_id IS NOT NULL))) IS TRUE),
  CONSTRAINT publishing_post_phase_pk PRIMARY KEY(id),
  CONSTRAINT publishing_post_phase_tenant_unique UNIQUE(workspace_id,id),
  CONSTRAINT publishing_post_phase_ordinal_unique UNIQUE(operation_id,ordinal)
);
--> statement-breakpoint
CREATE TABLE publishing_pilot_post_outcomes (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  phase_id uuid,
  producer_version bigint NOT NULL,
  job_fence bigint NOT NULL,
  kind text NOT NULL,
  reason text,
  remote_id text,
  next_offset bigint,
  sealed_session bytea,
  session_key_id text,
  evidence_hash text,
  actor_user_id uuid,
  audit_id uuid NOT NULL,
  result_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT publishing_post_outcome_bounds_ck CHECK ((producer_version BETWEEN 2 AND 9000000000000000 AND job_fence BETWEEN 0 AND 9000000000000000 AND result_hash ~ '^[a-f0-9]{64}$') IS TRUE),
  CONSTRAINT publishing_post_outcome_matrix_ck CHECK (((kind='session' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) BETWEEN 29 AND 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND evidence_hash IS NULL) OR (kind='progress' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset BETWEEN 0 AND 52428800 AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='video' AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) BETWEEN 1 AND 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='public' AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) BETWEEN 1 AND 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$') OR (kind='unknown' AND phase_id IS NOT NULL AND reason IN ('request_uncertain','evidence_unavailable','provider_failed','authority_unavailable','configuration_unavailable') AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='nonsubmitted' AND phase_id IS NOT NULL AND reason='deadline_before_dispatch' AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='cancelled' AND phase_id IS NULL AND reason='cancelled_before_claim' AND job_fence=0 AND actor_user_id IS NOT NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='unsent' AND phase_id IS NULL AND reason IN ('authority_revoked','grant_revoked','schedule_overdue') AND job_fence=0 AND actor_user_id IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL)) IS TRUE),
  CONSTRAINT publishing_post_outcome_pk PRIMARY KEY(id),
  CONSTRAINT publishing_post_outcome_tenant_unique UNIQUE(workspace_id,id),
  CONSTRAINT publishing_post_outcome_phase_unique UNIQUE(phase_id)
);
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases ADD CONSTRAINT publishing_post_phase_recovery_fk FOREIGN KEY (recovery_evidence_id) REFERENCES publishing_evidence_inbox(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_workspace_fk FOREIGN KEY (workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_job_fk FOREIGN KEY (job_id) REFERENCES publishing_jobs(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_account_fk FOREIGN KEY (workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_credential_fk FOREIGN KEY (workspace_id,credential_id) REFERENCES publishing_credential_vault(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_snapshot_fk FOREIGN KEY (workspace_id,placement_id,placement_revision) REFERENCES publishing_placement_snapshots(workspace_id,placement_id,revision) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_reservation_fk FOREIGN KEY (reservation_id) REFERENCES billing_pilot_reservations(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_grant_fk FOREIGN KEY (grant_id) REFERENCES billing_pilot_grants(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_audit_fk FOREIGN KEY (audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_initiator_fk FOREIGN KEY (initiator_user_id) REFERENCES users(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_observer_fk FOREIGN KEY (observer_user_id) REFERENCES users(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases ADD CONSTRAINT publishing_post_phase_operation_fk FOREIGN KEY (workspace_id,operation_id) REFERENCES publishing_pilot_post_operations(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_outcome_operation_fk FOREIGN KEY (workspace_id,operation_id) REFERENCES publishing_pilot_post_operations(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_outcome_phase_fk FOREIGN KEY (workspace_id,phase_id) REFERENCES publishing_pilot_post_phases(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_outcome_audit_fk FOREIGN KEY (audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_current_fk FOREIGN KEY (workspace_id,current_phase_id) REFERENCES publishing_pilot_post_phases(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_final_fk FOREIGN KEY (workspace_id,final_outcome_id) REFERENCES publishing_pilot_post_outcomes(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE FUNCTION publishing_post_assert_admission(w uuid,a uuid,jid uuid,pid uuid,rev integer,d text,aid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (
 SELECT 1 FROM publishing_jobs j
 JOIN publishing_placements p ON p.workspace_id=j.workspace_id AND p.id=j.placement_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=rev
 JOIN publishing_reviews r ON r.workspace_id=s.workspace_id AND r.placement_id=s.placement_id AND r.revision=s.revision AND r.approved_digest=s.snapshot_digest
 JOIN publishing_accounts ac ON ac.workspace_id=s.workspace_id AND ac.id=s.account_id
 JOIN publishing_credential_vault v ON v.workspace_id=ac.workspace_id AND v.id=ac.credential_id
 JOIN creative_distribution_retentions t ON t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision AND t.media_id=s.media_id
 JOIN identity_audit_events x ON x.workspace_id=j.workspace_id AND x.id=aid
 JOIN identity_memberships m ON m.workspace_id=j.workspace_id AND m.user_id=a
 WHERE j.workspace_id=w AND j.id=jid AND p.id=pid AND coalesce(s.review_author_user_id,CASE WHEN s.revision=1 THEN p.created_by END)=a AND r.reviewer_id=a AND j.initiator_user_id=a
 AND p.current_revision=rev AND p.approved_digest=d AND p.state='scheduled' AND j.snapshot_digest=d AND s.snapshot_digest=d AND j.placement_revision=rev
 AND j.job_kind='publish' AND j.status='ready' AND j.fence=0 AND j.attempts=0 AND j.effect_started_at IS NULL AND j.lease_until IS NULL
 AND j.not_before=s.scheduled_at AND j.execution_deadline=s.scheduled_at+interval '15 minutes' AND NOT p.automation_requested
 AND s.mode='youtube_shorts' AND s.audience='public' AND s.asset_version IS NOT NULL AND s.account_source_version IS NOT NULL
 AND ac.granted_scopes && ARRAY['https://www.googleapis.com/auth/youtube.upload','https://www.googleapis.com/auth/youtube','https://www.googleapis.com/auth/youtube.force-ssl','https://www.googleapis.com/auth/youtubepartner']::text[]
 AND ac.granted_scopes && ARRAY['https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/youtube','https://www.googleapis.com/auth/youtube.force-ssl','https://www.googleapis.com/auth/youtubepartner']::text[]
 AND ac.provider='youtube' AND ac.status='connected' AND ac.mode_capabilities->>'youtube_shorts'='true'
 AND v.purpose='publishing' AND v.provider='youtube' AND v.subject_ref=ac.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds'
 AND t.released_at IS NULL AND t.media_version::text=s.asset_version AND t.object_version=s.immutable_object_version
 AND t.execution_approval_id=s.execution_approval_id AND t.checksum_sha256=s.media_sha256 AND t.byte_size=s.media_bytes AND t.content_type='video/mp4'
 AND x.actor_user_id=a AND x.actor_kind='user' AND x.action='publishing.post.confirmed' AND x.target_type='publication_job' AND x.target_id=jid::text AND x.metadata=jsonb_build_object('revision',rev)
 )
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_assert_bound(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (
 SELECT 1 FROM publishing_pilot_post_operations o
 JOIN publishing_jobs j ON j.id=o.job_id AND j.workspace_id=o.workspace_id AND j.placement_id=o.placement_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision AND s.snapshot_digest=o.snapshot_digest
 JOIN publishing_reviews v ON v.workspace_id=s.workspace_id AND v.placement_id=s.placement_id AND v.revision=s.revision AND v.approved_digest=s.snapshot_digest
 JOIN billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id AND r.grant_id=o.grant_id AND r.producer='publishing'
 JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.workspace_id=o.workspace_id AND l.meter='publishing.posts' AND l.requested=1
 JOIN billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=o.workspace_id
 JOIN identity_audit_events a ON a.id=o.audit_id AND a.workspace_id=o.workspace_id
 WHERE o.workspace_id=w AND o.id=op AND o.protocol='pilot_publishing_post_v1'
 AND v.reviewer_id=o.initiator_user_id AND j.initiator_user_id=o.initiator_user_id AND j.placement_revision=o.placement_revision AND j.snapshot_digest=o.snapshot_digest
 AND r.operation_id=o.id AND r.job_or_resource_id=o.job_id::text AND r.idempotency_key=o.job_id::text AND r.intent_hash=o.intent_hash AND r.policy_hash=o.policy_hash AND g.policy_hash=o.policy_hash
 AND r.intent_json=jsonb_build_object('protocol','pilot_publishing_post_v1','workspaceId',w::text,'actorId',o.initiator_user_id::text,'operationId',op::text,'jobId',o.job_id::text,'placementId',o.placement_id::text,'revision',o.placement_revision,'snapshotDigest',o.snapshot_digest,'auditId',o.audit_id::text)
 AND a.actor_user_id=o.initiator_user_id AND a.actor_kind='user' AND a.action='publishing.post.confirmed' AND a.target_type='publication_job' AND a.target_id=o.job_id::text AND a.metadata=jsonb_build_object('revision',o.placement_revision)
 AND s.account_id=o.account_id AND s.mode='youtube_shorts' AND s.audience='public'
 )
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_outcome_hash(r publishing_pilot_post_outcomes) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT encode(digest(convert_to(jsonb_build_object('id',r.id,'workspace_id',r.workspace_id,'operation_id',r.operation_id,'phase_id',r.phase_id,'producer_version',r.producer_version,'job_fence',r.job_fence,'kind',r.kind,'reason',r.reason,'remote_id',r.remote_id,'next_offset',r.next_offset,'sealed_session',encode(r.sealed_session,'hex'),'session_key_id',r.session_key_id,'evidence_hash',r.evidence_hash,'actor_user_id',r.actor_user_id,'audit_id',r.audit_id)::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_assert_terminal(w uuid,op uuid,result uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE o publishing_pilot_post_operations; r publishing_pilot_post_outcomes; p publishing_pilot_post_phases;
BEGIN
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op;
 SELECT * INTO STRICT r FROM publishing_pilot_post_outcomes WHERE workspace_id=w AND operation_id=op AND id=result;
 IF NOT publishing_post_assert_bound(w,op) OR o.final_outcome_id IS DISTINCT FROM result OR o.version<>r.producer_version OR r.result_hash<>publishing_post_outcome_hash(r) THEN RAISE EXCEPTION 'Original publication terminal proof mismatch' USING ERRCODE='23514'; END IF;
 IF r.kind='public' AND o.state='published' AND r.remote_id=o.remote_id AND r.phase_id IS NOT NULL THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND id=r.phase_id;
  IF p.kind NOT IN ('verify','recover') OR r.job_fence<>p.job_fence OR r.producer_version<>p.operation_version+1 THEN RAISE EXCEPTION 'Invalid public proof' USING ERRCODE='23514'; END IF;
  RETURN 'capture';
 ELSIF r.kind IN ('cancelled','unsent') AND o.state=(CASE WHEN r.kind='cancelled' THEN 'cancelled' ELSE 'failed' END) AND r.phase_id IS NULL AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=op) THEN RETURN 'release';
 ELSIF r.kind='nonsubmitted' AND o.state='failed' AND r.phase_id IS NOT NULL THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND id=r.phase_id;
  IF p.kind='initialize' AND p.ordinal=1 AND o.sealed_session IS NULL AND o.remote_id IS NULL AND r.job_fence=p.job_fence AND r.producer_version=p.operation_version+1 THEN RETURN 'release'; END IF;
 END IF;
 RAISE EXCEPTION 'Unknown/accepted upload cannot settle delivery' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_operation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r publishing_pilot_post_outcomes; p publishing_pilot_post_phases;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Permanent publication operation' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.version<>1 OR NEW.state<>'ready' OR NEW.current_phase_id IS NOT NULL OR NEW.final_outcome_id IS NOT NULL OR NEW.remote_id IS NOT NULL OR NEW.sealed_session IS NOT NULL OR NEW.session_key_id IS NOT NULL OR NEW.next_offset<>0 OR NEW.observer_user_id IS NOT NULL OR NEW.creation_transaction_id<>txid_current()
   OR NOT publishing_post_assert_admission(NEW.workspace_id,NEW.initiator_user_id,NEW.job_id,NEW.placement_id,NEW.placement_revision,NEW.snapshot_digest,NEW.audit_id)
   OR NOT EXISTS(SELECT 1 FROM publishing_accounts a WHERE a.workspace_id=NEW.workspace_id AND a.id=NEW.account_id AND a.revision=NEW.account_revision AND a.provider_subject=NEW.provider_subject AND a.credential_id=NEW.credential_id)
   THEN RAISE EXCEPTION 'Invalid publication admission' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['version','state','next_offset','current_phase_id','final_outcome_id','remote_id','sealed_session','session_key_id','observer_user_id','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','state','next_offset','current_phase_id','final_outcome_id','remote_id','sealed_session','session_key_id','observer_user_id','updated_at']) OR OLD.final_outcome_id IS NOT NULL OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Immutable publication binding/version' USING ERRCODE='23514'; END IF;
 IF NEW.observer_user_id IS DISTINCT FROM OLD.observer_user_id THEN
  IF NEW.observer_user_id IS NULL OR NEW.state IS DISTINCT FROM OLD.state OR NEW.current_phase_id IS DISTINCT FROM OLD.current_phase_id OR NEW.final_outcome_id IS DISTINCT FROM OLD.final_outcome_id OR NEW.next_offset<>OLD.next_offset OR NEW.remote_id IS DISTINCT FROM OLD.remote_id OR NEW.sealed_session IS DISTINCT FROM OLD.sealed_session OR NEW.session_key_id IS DISTINCT FROM OLD.session_key_id
   OR NOT EXISTS(SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id JOIN identity_audit_events a ON a.workspace_id=w.id AND a.actor_user_id=w.owner_user_id AND a.action='publishing.post.adopted' AND a.target_type='publication_operation' AND a.target_id=NEW.id::text AND a.metadata='{}'::jsonb WHERE w.id=NEW.workspace_id AND w.owner_user_id=NEW.observer_user_id) THEN RAISE EXCEPTION 'Invalid observe-only adoption' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.current_phase_id IS DISTINCT FROM OLD.current_phase_id THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=NEW.workspace_id AND operation_id=NEW.id AND id=NEW.current_phase_id;
  IF p.operation_version<>NEW.version OR NEW.state<>'dispatched' OR NEW.final_outcome_id IS NOT NULL OR NEW.next_offset<>OLD.next_offset OR NEW.remote_id IS DISTINCT FROM OLD.remote_id OR NEW.sealed_session IS DISTINCT FROM OLD.sealed_session OR NEW.session_key_id IS DISTINCT FROM OLD.session_key_id THEN RAISE EXCEPTION 'Invalid dispatch transition' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO STRICT r FROM publishing_pilot_post_outcomes WHERE workspace_id=NEW.workspace_id AND operation_id=NEW.id AND producer_version=NEW.version;
 IF r.phase_id IS DISTINCT FROM OLD.current_phase_id THEN RAISE EXCEPTION 'Outcome phase changed' USING ERRCODE='23514'; END IF;
 IF r.kind='session' THEN
  IF NEW.state<>'ready' OR NEW.sealed_session IS DISTINCT FROM r.sealed_session OR NEW.session_key_id IS DISTINCT FROM r.session_key_id OR NEW.next_offset<>0 OR NEW.remote_id IS NOT NULL OR NEW.final_outcome_id IS NOT NULL THEN RAISE EXCEPTION 'Session transition' USING ERRCODE='23514'; END IF;
 ELSIF r.kind='progress' THEN
  IF NEW.state<>'ready' OR NEW.next_offset<>r.next_offset OR NEW.next_offset<OLD.next_offset OR NEW.remote_id IS DISTINCT FROM OLD.remote_id OR NEW.sealed_session IS DISTINCT FROM OLD.sealed_session OR NEW.session_key_id IS DISTINCT FROM OLD.session_key_id OR NEW.final_outcome_id IS NOT NULL THEN RAISE EXCEPTION 'Progress transition' USING ERRCODE='23514'; END IF;
 ELSIF r.kind='video' THEN
  IF NEW.state<>'ready' OR NEW.remote_id IS DISTINCT FROM r.remote_id OR NEW.sealed_session IS DISTINCT FROM OLD.sealed_session OR NEW.session_key_id IS DISTINCT FROM OLD.session_key_id OR NEW.next_offset<>OLD.next_offset OR NEW.final_outcome_id IS NOT NULL THEN RAISE EXCEPTION 'Video transition' USING ERRCODE='23514'; END IF;
 ELSIF r.kind IN ('public','cancelled','unsent') OR (r.kind='nonsubmitted' AND EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE id=r.phase_id AND kind='initialize' AND ordinal=1)) THEN
  IF NEW.final_outcome_id IS DISTINCT FROM r.id OR NEW.state<>(CASE r.kind WHEN 'public' THEN 'published' WHEN 'cancelled' THEN 'cancelled' ELSE 'failed' END) OR NEW.next_offset<>OLD.next_offset OR NEW.sealed_session IS DISTINCT FROM OLD.sealed_session OR NEW.session_key_id IS DISTINCT FROM OLD.session_key_id OR NEW.remote_id IS DISTINCT FROM OLD.remote_id THEN RAISE EXCEPTION 'Terminal transition' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.state<>'unknown' OR NEW.final_outcome_id IS NOT NULL OR NEW.next_offset<>OLD.next_offset OR NEW.remote_id IS DISTINCT FROM OLD.remote_id OR NEW.sealed_session IS DISTINCT FROM OLD.sealed_session OR NEW.session_key_id IS DISTINCT FROM OLD.session_key_id THEN RAISE EXCEPTION 'Unknown cannot clear original effect' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_post_operation_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_pilot_post_operations FOR EACH ROW EXECUTE FUNCTION publishing_post_operation_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_post_phase_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations; j publishing_jobs; last_ordinal integer;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable publication phase' USING ERRCODE='23514'; END IF;
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
 SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=NEW.workspace_id AND id=o.job_id;
 SELECT coalesce(max(ordinal),0) INTO last_ordinal FROM publishing_pilot_post_phases WHERE operation_id=o.id;
 IF NOT publishing_post_assert_bound(o.workspace_id,o.id) OR o.final_outcome_id IS NOT NULL OR NEW.ordinal<>last_ordinal+1 OR NEW.operation_version<>o.version+1 OR j.status<>'leased' OR j.fence<>NEW.job_fence OR (j.lease_until IS NULL OR j.lease_until<=clock_timestamp()) OR j.effect_started_at IS NULL OR NEW.start_offset<>o.next_offset THEN RAISE EXCEPTION 'Unfenced publication phase' USING ERRCODE='23514'; END IF;
 IF NEW.kind IN ('initialize','upload') AND NOT EXISTS(
  SELECT 1 FROM billing_pilot_grants g JOIN publishing_accounts a ON a.workspace_id=g.workspace_id AND a.id=o.account_id
  JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=o.credential_id
  JOIN publishing_placements pl ON pl.workspace_id=o.workspace_id AND pl.id=o.placement_id
  JOIN creative_distribution_retentions t ON t.workspace_id=o.workspace_id AND t.placement_id=o.placement_id AND t.placement_revision=o.placement_revision
  WHERE o.observer_user_id IS NULL AND g.id=o.grant_id AND g.state='active' AND g.policy_hash=o.policy_hash AND a.granted_scopes && ARRAY['https://www.googleapis.com/auth/youtube.upload','https://www.googleapis.com/auth/youtube','https://www.googleapis.com/auth/youtube.force-ssl','https://www.googleapis.com/auth/youtubepartner']::text[]
 AND a.granted_scopes && ARRAY['https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/youtube','https://www.googleapis.com/auth/youtube.force-ssl','https://www.googleapis.com/auth/youtubepartner']::text[] AND a.status='connected' AND a.revision=o.account_revision AND a.provider_subject=o.provider_subject AND a.credential_id=o.credential_id
  AND v.purpose='publishing' AND v.provider='youtube' AND v.subject_ref=o.account_id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds'
  AND pl.current_revision=o.placement_revision AND pl.approved_digest=o.snapshot_digest AND pl.state IN ('scheduled','dispatching','processing','outcome_unknown') AND NOT pl.automation_requested
  AND t.released_at IS NULL AND j.execution_deadline>clock_timestamp() AND EXISTS(SELECT 1 FROM publishing_placement_snapshots s WHERE s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision AND s.scheduled_at<=clock_timestamp())
 ) THEN RAISE EXCEPTION 'Current content dispatch authority unavailable' USING ERRCODE='23514'; END IF;
 IF NEW.kind='initialize' THEN
  IF o.state<>'ready' OR last_ordinal<>0 OR o.current_phase_id IS NOT NULL OR o.sealed_session IS NOT NULL OR o.remote_id IS NOT NULL OR NEW.actor_user_id<>o.initiator_user_id THEN RAISE EXCEPTION 'Never retry initialize' USING ERRCODE='23514'; END IF;
 ELSIF NEW.kind='upload' THEN
  IF o.state<>'ready' OR o.sealed_session IS NULL OR o.remote_id IS NOT NULL OR NEW.actor_user_id<>o.initiator_user_id THEN RAISE EXCEPTION 'Upload requires known acknowledged session' USING ERRCODE='23514'; END IF;
 ELSIF NEW.kind='probe' THEN
  IF o.sealed_session IS NULL OR o.remote_id IS NOT NULL THEN RAISE EXCEPTION 'Probe requires original session' USING ERRCODE='23514'; END IF;
 ELSIF NEW.kind='verify' THEN
  IF o.remote_id IS NULL THEN RAISE EXCEPTION 'Verify requires original remote id' USING ERRCODE='23514'; END IF;
 ELSIF NEW.kind='recover' THEN
  IF o.state NOT IN ('ready','unknown','dispatched') OR NOT EXISTS(
   SELECT 1 FROM publishing_evidence_inbox e JOIN publishing_pilot_post_phases prior_phase ON prior_phase.id::text=e.redacted_evidence->>'phaseId' AND prior_phase.workspace_id=e.workspace_id AND prior_phase.operation_id=o.id
   WHERE e.id=NEW.recovery_evidence_id AND e.workspace_id=o.workspace_id AND e.job_id=o.job_id AND e.fence=prior_phase.job_fence AND e.fence<NEW.job_fence
   AND e.redacted_evidence->>'protocol'='pilot_publication_late_v1' AND e.redacted_evidence->>'operationId'=o.id::text
   AND ((prior_phase.kind='initialize' AND e.redacted_evidence->'outcome'->>'kind'='session' AND o.sealed_session IS NULL AND o.remote_id IS NULL AND o.next_offset=0) OR (prior_phase.kind IN ('upload','probe') AND e.redacted_evidence->'outcome'->>'kind'='video' AND (o.remote_id IS NULL OR o.remote_id=e.redacted_evidence->'outcome'->>'remoteId')) OR (prior_phase.kind='verify' AND e.redacted_evidence->'outcome'->>'kind'='public'))
  ) THEN RAISE EXCEPTION 'Invalid original late receipt' USING ERRCODE='23514'; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_memberships m JOIN identity_workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=o.workspace_id AND m.user_id=NEW.actor_user_id AND (NEW.actor_user_id=o.initiator_user_id OR (NEW.kind IN ('probe','verify','recover') AND NEW.actor_user_id=o.observer_user_id AND w.owner_user_id=NEW.actor_user_id))) THEN RAISE EXCEPTION 'Current phase authority unavailable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_post_phase_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_pilot_post_phases FOR EACH ROW EXECUTE FUNCTION publishing_post_phase_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_post_outcome_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations; p publishing_pilot_post_phases; j publishing_jobs;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable publication outcome' USING ERRCODE='23514'; END IF;
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
 SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=NEW.workspace_id AND id=o.job_id;
 IF o.final_outcome_id IS NOT NULL OR NEW.producer_version<>o.version+1 OR NOT publishing_post_assert_bound(o.workspace_id,o.id) THEN RAISE EXCEPTION 'Original outcome binding/version' USING ERRCODE='23514'; END IF;
 IF NEW.kind IN ('cancelled','unsent') THEN
  IF o.current_phase_id IS NOT NULL OR o.state<>'ready' OR j.fence<>0 OR j.attempts<>0 OR j.effect_started_at IS NOT NULL OR j.lease_until IS NOT NULL OR j.status<>'complete' OR (NEW.kind='cancelled' AND ((j.reason IS NULL OR j.reason NOT IN ('cancelled_by_member','rescheduled_before_claim')) OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=NEW.actor_user_id))) OR (NEW.kind='unsent' AND (j.reason IS DISTINCT FROM NEW.reason OR NOT ((NEW.reason='authority_revoked' AND NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=o.initiator_user_id)) OR (NEW.reason='grant_revoked' AND EXISTS(SELECT 1 FROM billing_pilot_grants WHERE id=o.grant_id AND state='revoked')) OR (NEW.reason='schedule_overdue' AND j.execution_deadline<=clock_timestamp())))) THEN RAISE EXCEPTION 'Cannot cancel claimed/unknown delivery' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=NEW.workspace_id AND operation_id=o.id AND id=NEW.phase_id;
  IF o.current_phase_id IS DISTINCT FROM NEW.phase_id OR o.state<>'dispatched' OR p.operation_version<>o.version OR p.job_fence<>NEW.job_fence OR j.fence<>NEW.job_fence OR j.status<>'leased' OR (j.lease_until IS NULL OR j.lease_until<=clock_timestamp()) OR NEW.actor_user_id IS NOT NULL
   OR NOT ((p.kind='initialize' AND NEW.kind IN ('session','unknown','nonsubmitted')) OR (p.kind IN ('upload','probe') AND NEW.kind IN ('progress','video','unknown','nonsubmitted')) OR (p.kind='verify' AND NEW.kind IN ('public','unknown','nonsubmitted')) OR (p.kind='recover' AND NEW.kind IN ('session','video','public')))
   OR (NEW.kind='public' AND NEW.remote_id IS DISTINCT FROM o.remote_id)
   OR (NEW.kind='progress' AND (NEW.next_offset<o.next_offset OR NEW.next_offset>=(SELECT media_bytes FROM publishing_placement_snapshots WHERE workspace_id=o.workspace_id AND placement_id=o.placement_id AND revision=o.placement_revision))) THEN RAISE EXCEPTION 'Invalid exact phase outcome' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.phase_id IS NOT NULL AND p.kind='recover' AND NOT EXISTS(
  SELECT 1 FROM publishing_evidence_inbox e WHERE e.id=p.recovery_evidence_id AND e.redacted_evidence->'outcome'->>'kind'=NEW.kind
  AND (e.redacted_evidence->'outcome'->>'remoteId') IS NOT DISTINCT FROM NEW.remote_id
  AND (e.redacted_evidence->'outcome'->>'evidenceHash') IS NOT DISTINCT FROM NEW.evidence_hash
  AND (e.redacted_evidence->'outcome'->>'sessionKeyId') IS NOT DISTINCT FROM NEW.session_key_id
  AND decode(e.redacted_evidence->'outcome'->>'sealedSession','hex') IS NOT DISTINCT FROM NEW.sealed_session
 ) THEN RAISE EXCEPTION 'Late receipt body changed' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_audit_events a WHERE a.id=NEW.audit_id AND a.workspace_id=NEW.workspace_id AND a.action='publishing.post.observed' AND a.target_type='publication_outcome' AND a.target_id=NEW.id::text AND a.metadata=jsonb_build_object('kind',NEW.kind) AND a.actor_user_id IS NOT DISTINCT FROM NEW.actor_user_id AND a.actor_kind=CASE WHEN NEW.actor_user_id IS NULL THEN 'system' ELSE 'user' END) THEN RAISE EXCEPTION 'Actual outcome audit missing' USING ERRCODE='23514'; END IF;
 NEW.result_hash:=publishing_post_outcome_hash(NEW);
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_post_outcome_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_pilot_post_outcomes FOR EACH ROW EXECUTE FUNCTION publishing_post_outcome_guard();

--> statement-breakpoint
CREATE FUNCTION publishing_post_bound_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT publishing_post_assert_bound(NEW.workspace_id,NEW.id) THEN RAISE EXCEPTION 'Unbound publication cannot commit' USING ERRCODE='23514'; END IF;
 IF NEW.final_outcome_id IS NOT NULL THEN PERFORM publishing_post_assert_terminal(NEW.workspace_id,NEW.id,NEW.final_outcome_id); END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER publishing_post_bound_commit_guard AFTER INSERT OR UPDATE ON publishing_pilot_post_operations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publishing_post_bound_commit_guard();

--> statement-breakpoint
CREATE FUNCTION publishing_post_late_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN
  IF OLD.redacted_evidence->>'protocol'='pilot_publication_late_v1' THEN RAISE EXCEPTION 'Immutable late publication evidence' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 END IF;
 IF NEW.redacted_evidence->>'protocol'='pilot_publication_late_v1' AND NOT EXISTS(
  SELECT 1 FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_phases p ON p.workspace_id=o.workspace_id AND p.operation_id=o.id
  WHERE o.workspace_id=NEW.workspace_id AND o.job_id=NEW.job_id AND o.id::text=NEW.redacted_evidence->>'operationId' AND p.id::text=NEW.redacted_evidence->>'phaseId' AND p.job_fence=NEW.fence
  AND octet_length(NEW.redacted_evidence::text)<=40000
  AND (SELECT count(*) FROM jsonb_object_keys(NEW.redacted_evidence))=4
  AND ((p.kind='initialize' AND NEW.redacted_evidence->'outcome'->>'kind'='session' AND NEW.redacted_evidence->'outcome'->>'sealedSession' ~ '^[a-f0-9]+$' AND length(NEW.redacted_evidence->'outcome'->>'sealedSession') BETWEEN 58 AND 32768 AND length(NEW.redacted_evidence->'outcome'->>'sealedSession')%2=0 AND NEW.redacted_evidence->'outcome'->>'sessionKeyId' ~ '^[A-Za-z0-9._-]{1,64}$')
    OR (p.kind IN ('upload','probe') AND NEW.redacted_evidence->'outcome'->>'kind'='video' AND length(NEW.redacted_evidence->'outcome'->>'remoteId') BETWEEN 1 AND 256)
    OR (p.kind='verify' AND NEW.redacted_evidence->'outcome'->>'kind'='public' AND NEW.redacted_evidence->'outcome'->>'remoteId'=o.remote_id AND NEW.redacted_evidence->'outcome'->>'evidenceHash' ~ '^[a-f0-9]{64}$'))
 ) THEN RAISE EXCEPTION 'Late evidence does not belong to original phase' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_post_late_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_evidence_inbox FOR EACH ROW EXECUTE FUNCTION publishing_post_late_evidence_guard();
