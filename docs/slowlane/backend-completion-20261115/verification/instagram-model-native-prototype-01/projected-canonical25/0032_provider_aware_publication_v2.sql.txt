-- Registered0032: provider-aware original publication; the reviewed candidate body follows verbatim.
-- UNREGISTERED0032 RECONSTRUCTED WIP. Original /tmp draft was lost on runtime reset.
-- This is a NEW proposal requiring fresh native/independent verification; no historical byte-equality claim.
CREATE TABLE publishing_tiktok_creator_reviews (
 id uuid NOT NULL, workspace_id uuid NOT NULL, actor_user_id uuid NOT NULL,
 account_id uuid NOT NULL, account_revision bigint NOT NULL,
 credential_id uuid NOT NULL, credential_revision bigint NOT NULL, credential_fingerprint text NOT NULL,
 actor_session_hash text NOT NULL, session_key_id text NOT NULL, provider_subject text NOT NULL,
 creator jsonb NOT NULL, observed_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 audit_id uuid NOT NULL, result_hash text NOT NULL, creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
 CONSTRAINT publishing_tiktok_creator_review_pk PRIMARY KEY(id),
 CONSTRAINT publishing_tiktok_creator_review_tenant_unique UNIQUE(workspace_id,id),
 CONSTRAINT publishing_tiktok_creator_review_bounds_ck CHECK ((account_revision BETWEEN 1 AND 9000000000000000 AND credential_revision BETWEEN 1 AND 9000000000000000 AND expires_at=observed_at+interval '5 minutes' AND credential_fingerprint ~ '^[a-f0-9]{64}$' AND actor_session_hash ~ '^[a-f0-9]{64}$' AND result_hash ~ '^[a-f0-9]{64}$' AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND length(provider_subject) BETWEEN 1 AND 256 AND octet_length(creator::text)<=8192) IS TRUE),
 CONSTRAINT publishing_tiktok_creator_review_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_actor_fk FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_audit_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_account_fk FOREIGN KEY(workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_credential_fk FOREIGN KEY(workspace_id,credential_id) REFERENCES publishing_credential_vault(workspace_id,id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX publishing_tiktok_creator_review_account_idx ON publishing_tiktok_creator_reviews(workspace_id,account_id,observed_at);
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations
 ADD COLUMN provider text NOT NULL DEFAULT 'youtube',
 ADD COLUMN provider_operation_id text,
 ADD COLUMN creator_receipt_id uuid,
 ADD CONSTRAINT publishing_post_operation_creator_fk FOREIGN KEY(workspace_id,creator_receipt_id) REFERENCES publishing_tiktok_creator_reviews(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations DROP CONSTRAINT publishing_post_operation_protocol_ck;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_protocol_ck CHECK (((protocol='pilot_publishing_post_v1' AND provider='youtube' AND creator_receipt_id IS NULL AND provider_operation_id IS NULL) OR (protocol='pilot_publishing_post_v2' AND provider='tiktok' AND creator_receipt_id IS NOT NULL AND next_offset=0 AND (provider_operation_id IS NULL OR length(provider_operation_id) BETWEEN 1 AND 64))) IS TRUE);
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases ADD COLUMN protocol text NOT NULL DEFAULT 'pilot_publishing_post_v1', ADD COLUMN fetch_token_hash text, ADD COLUMN fetch_expires_at timestamptz;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases DROP CONSTRAINT publishing_post_phase_kind_ck;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases ADD CONSTRAINT publishing_post_phase_kind_ck CHECK ((((protocol='pilot_publishing_post_v1' AND kind IN ('initialize','upload','probe','verify','recover') AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL) OR (protocol='pilot_publishing_post_v2' AND kind IN ('creator_check','initialize','probe','verify','recover') AND start_offset=0 AND ((kind='initialize' AND fetch_token_hash ~ '^[a-f0-9]{64}$' AND fetch_expires_at>created_at AND fetch_expires_at<=created_at+interval '15 minutes') OR (kind<>'initialize' AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL)))) AND request_digest ~ '^[a-f0-9]{64}$' AND ((kind='recover')=(recovery_evidence_id IS NOT NULL))) IS TRUE);
--> statement-breakpoint
CREATE UNIQUE INDEX publishing_post_phase_fetch_token_unique ON publishing_pilot_post_phases(fetch_token_hash) WHERE fetch_token_hash IS NOT NULL;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD COLUMN protocol text NOT NULL DEFAULT 'pilot_publishing_post_v1', ADD COLUMN provider_receipt jsonb;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes DROP CONSTRAINT publishing_post_outcome_matrix_ck;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_outcome_matrix_ck CHECK (((protocol='pilot_publishing_post_v1' AND provider_receipt IS NULL AND (((kind='session' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) BETWEEN 29 AND 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND evidence_hash IS NULL) OR (kind='progress' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset BETWEEN 0 AND 52428800 AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='video' AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) BETWEEN 1 AND 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='public' AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) BETWEEN 1 AND 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$') OR (kind='unknown' AND phase_id IS NOT NULL AND reason IN ('request_uncertain','evidence_unavailable','provider_failed','authority_unavailable','configuration_unavailable') AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='nonsubmitted' AND phase_id IS NOT NULL AND reason='deadline_before_dispatch' AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='cancelled' AND phase_id IS NULL AND reason='cancelled_before_claim' AND job_fence=0 AND actor_user_id IS NOT NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='unsent' AND phase_id IS NULL AND reason IN ('authority_revoked','grant_revoked','schedule_overdue') AND job_fence=0 AND actor_user_id IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL)) IS TRUE)) OR (protocol='pilot_publishing_post_v2' AND (provider_receipt IS NULL OR octet_length(provider_receipt::text)<=32768) AND (next_offset IS NULL AND (
 (kind='creator' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_creator_check_v1' AND jsonb_typeof(provider_receipt->'eligible')='boolean' AND jsonb_typeof(provider_receipt->'creator')='object')
 OR (kind='session' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) BETWEEN 29 AND 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_session_v1' AND length(provider_receipt->>'publishId') BETWEEN 1 AND 64 AND provider_receipt->>'sourceTokenDigest' ~ '^[a-f0-9]{64}$' AND provider_receipt->>'sourceExpiresAtMs' ~ '^[0-9]{1,16}$')
 OR (kind='processing' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PROCESSING_DOWNLOAD')
 OR (kind='public' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id ~ '^[0-9]{1,20}$' AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$' AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_array_length(provider_receipt->'publicIds')=1)
 OR (kind='unknown' AND phase_id IS NOT NULL AND reason IN ('request_uncertain','evidence_unavailable','provider_failed','authority_unavailable','configuration_unavailable','public_cardinality_unavailable') AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND ((reason='public_cardinality_unavailable' AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_array_length(provider_receipt->'publicIds') BETWEEN 1 AND 100) OR (reason<>'public_cardinality_unavailable' AND provider_receipt IS NULL)))
 OR (kind='nonsubmitted' AND phase_id IS NOT NULL AND reason='deadline_before_dispatch' AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL)
 OR (kind='cancelled' AND phase_id IS NULL AND reason='cancelled_before_content' AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NOT NULL)
 OR (kind='unsent' AND phase_id IS NULL AND reason IN ('authority_revoked','grant_revoked','schedule_overdue') AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL)
)))) IS TRUE);
--> statement-breakpoint
CREATE FUNCTION publishing_tiktok_creator_shape(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 RETURN (jsonb_typeof(v)='object' AND (SELECT count(*)=7 FROM jsonb_object_keys(v)) AND jsonb_typeof(v->'username')='string' AND length(v->>'username') BETWEEN 1 AND 128 AND jsonb_typeof(v->'nickname')='string' AND length(v->>'nickname') BETWEEN 1 AND 256 AND jsonb_typeof(v->'privacyLevelOptions')='array' AND jsonb_array_length(v->'privacyLevelOptions') BETWEEN 1 AND 8 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'privacyLevelOptions') x WHERE jsonb_typeof(x)<>'string' OR length(x#>>'{}') NOT BETWEEN 1 AND 64) AND jsonb_typeof(v->'commentDisabled')='boolean' AND jsonb_typeof(v->'duetDisabled')='boolean' AND jsonb_typeof(v->'stitchDisabled')='boolean' AND jsonb_typeof(v->'maxVideoPostDurationSec')='number' AND v->>'maxVideoPostDurationSec' ~ '^[0-9]{1,4}$' AND (v->>'maxVideoPostDurationSec')::integer BETWEEN 1 AND 3600) IS TRUE;
EXCEPTION WHEN OTHERS THEN RETURN false; END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_tiktok_creator_eligible(v jsonb,c jsonb,d bigint) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 RETURN (publishing_tiktok_creator_shape(v) AND jsonb_typeof(c)='object' AND (SELECT count(*)=11 FROM jsonb_object_keys(c)) AND c->>'creatorReceiptId' ~ '^[a-f0-9-]{36}$' AND c->>'creatorReceiptDigest' ~ '^[a-f0-9]{64}$' AND c->>'privacyLevel'='PUBLIC_TO_EVERYONE' AND v->'privacyLevelOptions' ? 'PUBLIC_TO_EVERYONE' AND d BETWEEN 1 AND (v->>'maxVideoPostDurationSec')::bigint*1000 AND jsonb_typeof(c->'allowComment')='boolean' AND jsonb_typeof(c->'allowDuet')='boolean' AND jsonb_typeof(c->'allowStitch')='boolean' AND (NOT (c->>'allowComment')::boolean OR NOT (v->>'commentDisabled')::boolean) AND (NOT (c->>'allowDuet')::boolean OR NOT (v->>'duetDisabled')::boolean) AND (NOT (c->>'allowStitch')::boolean OR NOT (v->>'stitchDisabled')::boolean) AND jsonb_typeof(c->'commercialContent')='boolean' AND jsonb_typeof(c->'brandOrganic')='boolean' AND jsonb_typeof(c->'brandContent')='boolean' AND (c->>'commercialContent')::boolean=((c->>'brandOrganic')::boolean OR (c->>'brandContent')::boolean) AND c->'musicUsageConfirmed'='true'::jsonb AND jsonb_typeof(c->'brandedContentTermsConfirmed')='boolean' AND (NOT (c->>'brandContent')::boolean OR (c->>'brandedContentTermsConfirmed')::boolean)) IS TRUE;
EXCEPTION WHEN OTHERS THEN RETURN false; END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_tiktok_snapshot_context(v jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE c jsonb;
BEGIN
 c:=(v->>'_slowlane_tiktok_direct_v1')::jsonb;
 IF (jsonb_typeof(c)='object' AND (SELECT count(*)=9 FROM jsonb_object_keys(c)) AND c->>'protocol'='tiktok_direct_snapshot_v1' AND c->>'creatorReceiptId'=c->'consent'->>'creatorReceiptId' AND c->>'creatorReceiptDigest'=c->'consent'->>'creatorReceiptDigest' AND c->>'auditRevision' ~ '^[a-f0-9]{64}$' AND c->>'urlPropertyRevision' ~ '^[a-f0-9]{64}$' AND c->>'schedulingRevision' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(c->'durationMs')='number' AND c->>'durationMs' ~ '^[0-9]{1,7}$' AND publishing_tiktok_creator_eligible(c->'creator',c->'consent',(c->>'durationMs')::bigint) AND v->'disableComments'=to_jsonb(NOT (c->'consent'->>'allowComment')::boolean) AND v->'disableDuet'=to_jsonb(NOT (c->'consent'->>'allowDuet')::boolean) AND v->'disableStitch'=to_jsonb(NOT (c->'consent'->>'allowStitch')::boolean)) IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN c;
EXCEPTION WHEN OTHERS THEN RETURN NULL; END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_tiktok_status_shape(v jsonb,bytes bigint) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 RETURN (jsonb_typeof(v)='object' AND (SELECT count(*)=7 FROM jsonb_object_keys(v)) AND v->>'protocol'='tiktok_direct_status_v1' AND jsonb_typeof(v->'publishId')='string' AND length(v->>'publishId') BETWEEN 1 AND 64 AND v->>'status' IN ('PROCESSING_UPLOAD','PROCESSING_DOWNLOAD','PUBLISH_COMPLETE','FAILED') AND jsonb_typeof(v->'publicIds')='array' AND jsonb_array_length(v->'publicIds')<=100 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'publicIds') x WHERE jsonb_typeof(x)<>'string' OR x#>>'{}' !~ '^[0-9]{1,20}$') AND (SELECT count(*)=count(DISTINCT x) FROM jsonb_array_elements(v->'publicIds') x) AND (v->>'status'='PUBLISH_COMPLETE' OR jsonb_array_length(v->'publicIds')=0) AND ((v->>'status'='FAILED' AND jsonb_typeof(v->'failureReason')='string' AND length(v->>'failureReason') BETWEEN 1 AND 128) OR (v->>'status'<>'FAILED' AND v->'failureReason'='null'::jsonb)) AND (v->'uploadedBytes'='null'::jsonb OR (jsonb_typeof(v->'uploadedBytes')='number' AND v->>'uploadedBytes' ~ '^[0-9]{1,8}$' AND (v->>'uploadedBytes')::bigint BETWEEN 0 AND bytes)) AND (v->'downloadedBytes'='null'::jsonb OR (jsonb_typeof(v->'downloadedBytes')='number' AND v->>'downloadedBytes' ~ '^[0-9]{1,8}$' AND (v->>'downloadedBytes')::bigint BETWEEN 0 AND bytes))) IS TRUE;
EXCEPTION WHEN OTHERS THEN RETURN false; END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_tiktok_creator_hash(r publishing_tiktok_creator_reviews) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT encode(digest(convert_to((to_jsonb(r)-'result_hash')::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_tiktok_creator_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable actual creator review' USING ERRCODE='23514'; END IF;
 IF NEW.creation_transaction_id<>txid_current() OR NOT publishing_tiktok_creator_shape(NEW.creator) OR NOT EXISTS(
  SELECT 1 FROM identity_memberships m JOIN publishing_accounts a ON a.workspace_id=m.workspace_id AND a.id=NEW.account_id JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id JOIN identity_audit_events x ON x.workspace_id=a.workspace_id AND x.id=NEW.audit_id
  WHERE m.workspace_id=NEW.workspace_id AND m.user_id=NEW.actor_user_id AND a.provider='tiktok' AND a.status='connected' AND a.revision=NEW.account_revision AND a.provider_subject=NEW.provider_subject AND a.credential_id=NEW.credential_id AND a.granted_scopes @> ARRAY['video.publish']::text[] AND v.provider='tiktok' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revision=NEW.credential_revision AND encode(digest(v.sealed_payload,'sha256'),'hex')=NEW.credential_fingerprint AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds' AND x.actor_user_id=NEW.actor_user_id AND x.actor_kind='user' AND x.action='publishing.tiktok.creator_observed' AND x.target_type='tiktok_creator_review' AND x.target_id=NEW.id::text AND x.metadata='{}'::jsonb
 ) THEN RAISE EXCEPTION 'Current actual creator/vault/audit binding unavailable' USING ERRCODE='23514'; END IF;
 NEW.observed_at:=clock_timestamp();NEW.expires_at:=NEW.observed_at+interval '5 minutes';NEW.result_hash:=publishing_tiktok_creator_hash(NEW);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_tiktok_creator_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_tiktok_creator_reviews FOR EACH ROW EXECUTE FUNCTION publishing_tiktok_creator_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_post_has_operation_cardinality_anomaly(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 WITH originals AS (
  SELECT o.id,o.workspace_id,o.job_id,to_jsonb(o)->>'provider_operation_id' AS publish_id
  FROM publishing_pilot_post_operations o
  WHERE o.workspace_id=w AND o.protocol='pilot_publishing_post_v2' AND o.id=op
 ), observations AS (
  SELECT o.id AS operation_id,o.publish_id,r.kind,r.reason,to_jsonb(r)->'provider_receipt' AS receipt
  FROM originals o JOIN publishing_pilot_post_outcomes r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id
  JOIN publishing_pilot_post_phases p ON p.workspace_id=r.workspace_id AND p.operation_id=o.id AND p.id=r.phase_id AND p.job_fence=r.job_fence
  WHERE to_jsonb(r)->>'protocol'='pilot_publishing_post_v2' AND to_jsonb(p)->>'protocol'='pilot_publishing_post_v2'
  UNION ALL
  SELECT o.id,o.publish_id,e.redacted_evidence->'outcome'->>'kind',e.redacted_evidence->'outcome'->>'reason',e.redacted_evidence->'outcome'->'providerReceipt'
  FROM originals o JOIN publishing_evidence_inbox e ON e.workspace_id=o.workspace_id AND e.job_id=o.job_id
  JOIN publishing_pilot_post_phases p ON p.workspace_id=e.workspace_id AND p.operation_id=o.id AND p.id::text=e.redacted_evidence->>'phaseId' AND p.job_fence=e.fence
  WHERE to_jsonb(p)->>'protocol'='pilot_publishing_post_v2' AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2' AND e.redacted_evidence->>'operationId'=o.id::text
 )
 SELECT EXISTS(SELECT 1 FROM observations WHERE kind='unknown' AND reason='public_cardinality_unavailable')
 OR EXISTS(
  SELECT operation_id FROM observations
  CROSS JOIN LATERAL jsonb_array_elements(CASE
   WHEN (kind='public' OR (kind='unknown' AND reason='public_cardinality_unavailable'))
    AND receipt->>'protocol'='tiktok_direct_status_v1' AND receipt->>'publishId'=publish_id
    AND receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_typeof(receipt->'publicIds')='array'
   THEN receipt->'publicIds' ELSE '[]'::jsonb END) ids(value)
  WHERE jsonb_typeof(value)='string' AND value#>>'{}' ~ '^[0-9]{1,20}$'
  GROUP BY operation_id HAVING count(DISTINCT value#>>'{}')>1
 )
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_has_cardinality_anomaly(w uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM publishing_pilot_post_operations o WHERE o.workspace_id=w AND o.protocol='pilot_publishing_post_v2' AND publishing_post_has_operation_cardinality_anomaly(w,o.id))
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v2_check_phase(n publishing_pilot_post_phases) RETURNS publishing_pilot_post_phases LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations;j publishing_jobs;prev publishing_pilot_post_outcomes;prior publishing_pilot_post_phases;last_ordinal integer;c jsonb;
BEGIN
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=n.workspace_id AND id=n.operation_id;
 SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=o.workspace_id AND id=o.job_id;
 SELECT coalesce(max(ordinal),0) INTO last_ordinal FROM publishing_pilot_post_phases WHERE operation_id=o.id;
 IF n.protocol<>o.protocol OR o.protocol<>'pilot_publishing_post_v2' OR NOT publishing_post_v2_assert_bound(o.workspace_id,o.id) OR o.final_outcome_id IS NOT NULL OR n.ordinal<>last_ordinal+1 OR n.operation_version<>o.version+1 OR j.status<>'leased' OR j.fence<>n.job_fence OR j.lease_until IS NULL OR j.lease_until<=clock_timestamp() OR j.effect_started_at IS NULL OR n.start_offset<>0 OR n.created_at<clock_timestamp()-interval '25 seconds' OR n.created_at>clock_timestamp()+interval '1 second' THEN RAISE EXCEPTION 'Unfenced original TikTok phase' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_memberships m JOIN identity_workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=o.workspace_id AND m.user_id=n.actor_user_id AND (n.actor_user_id=o.initiator_user_id OR (n.kind IN ('probe','verify','recover') AND n.actor_user_id=o.observer_user_id AND w.owner_user_id=n.actor_user_id))) THEN RAISE EXCEPTION 'Current original TikTok phase actor unavailable' USING ERRCODE='23514'; END IF;
 IF n.kind IN ('creator_check','initialize') THEN
  IF publishing_post_has_cardinality_anomaly(o.workspace_id) OR o.observer_user_id IS NOT NULL OR n.actor_user_id<>o.initiator_user_id OR o.provider_operation_id IS NOT NULL OR o.sealed_session IS NOT NULL OR o.remote_id IS NOT NULL OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=o.id AND kind<>'creator_check') OR NOT EXISTS(
   SELECT 1 FROM publishing_accounts a JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=o.credential_id JOIN billing_pilot_grants g ON g.workspace_id=a.workspace_id AND g.id=o.grant_id JOIN publishing_placements pl ON pl.workspace_id=a.workspace_id AND pl.id=o.placement_id JOIN publishing_placement_snapshots s ON s.workspace_id=pl.workspace_id AND s.placement_id=pl.id AND s.revision=o.placement_revision JOIN creative_distribution_retentions t ON t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision
   WHERE a.workspace_id=o.workspace_id AND a.id=o.account_id AND a.provider='tiktok' AND a.status='connected' AND a.revision=o.account_revision AND a.provider_subject=o.provider_subject AND a.credential_id=o.credential_id AND a.granted_scopes @> ARRAY['video.publish']::text[] AND v.provider='tiktok' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds' AND g.state='active' AND g.policy_hash=o.policy_hash AND pl.current_revision=o.placement_revision AND pl.approved_digest=o.snapshot_digest AND pl.state='scheduled' AND NOT pl.automation_requested AND s.scheduled_at<=clock_timestamp() AND j.execution_deadline>clock_timestamp() AND t.released_at IS NULL AND t.media_id=s.media_id AND t.media_version::text=s.asset_version AND t.object_version=s.immutable_object_version AND t.checksum_sha256=s.media_sha256 AND t.byte_size=s.media_bytes AND t.execution_approval_id=s.execution_approval_id
  ) THEN RAISE EXCEPTION 'Current TikTok content/creator authority unavailable' USING ERRCODE='23514'; END IF;
  IF n.kind='creator_check' AND (SELECT count(*) FROM publishing_pilot_post_phases WHERE operation_id=o.id AND kind='creator_check')>=3 THEN RAISE EXCEPTION 'Bounded creator metadata retries exhausted' USING ERRCODE='23514'; END IF;
  IF n.kind='initialize' THEN
   SELECT r.* INTO prev FROM publishing_pilot_post_outcomes r JOIN publishing_pilot_post_phases p ON p.workspace_id=r.workspace_id AND p.id=r.phase_id WHERE r.workspace_id=o.workspace_id AND r.operation_id=o.id AND p.id=o.current_phase_id AND p.kind='creator_check' AND r.kind='creator' AND r.created_at>clock_timestamp()-interval '5 minutes';
   SELECT publishing_tiktok_snapshot_context(provider_options) INTO c FROM publishing_placement_snapshots WHERE workspace_id=o.workspace_id AND placement_id=o.placement_id AND revision=o.placement_revision;
   IF o.state<>'ready' OR prev.id IS NULL OR prev.provider_receipt->'eligible'<>'true'::jsonb OR NOT publishing_tiktok_creator_eligible(prev.provider_receipt->'creator',c->'consent',(c->>'durationMs')::bigint) THEN RAISE EXCEPTION 'Initialize needs actual fresh original creator approval' USING ERRCODE='23514'; END IF;
  END IF;
 ELSIF n.kind IN ('probe','verify') THEN
  IF o.provider_operation_id IS NULL OR o.sealed_session IS NULL THEN RAISE EXCEPTION 'Status lookup needs original publish locator' USING ERRCODE='23514'; END IF;
 ELSIF n.kind='recover' THEN
  IF NOT EXISTS(SELECT 1 FROM publishing_evidence_inbox e JOIN publishing_pilot_post_phases p ON p.workspace_id=e.workspace_id AND p.id::text=e.redacted_evidence->>'phaseId' AND p.operation_id=o.id WHERE e.id=n.recovery_evidence_id AND e.workspace_id=o.workspace_id AND e.job_id=o.job_id AND e.fence=p.job_fence AND e.fence<n.job_fence AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2' AND e.redacted_evidence->>'operationId'=o.id::text AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases used WHERE used.recovery_evidence_id=e.id) AND ((p.kind='initialize' AND e.redacted_evidence->'outcome'->>'kind'='session' AND o.provider_operation_id IS NULL AND o.sealed_session IS NULL AND o.remote_id IS NULL) OR (p.kind IN ('probe','verify') AND e.redacted_evidence->'outcome'->>'kind' IN ('public','unknown') AND e.redacted_evidence->'outcome'->'providerReceipt'->>'publishId'=o.provider_operation_id))) THEN RAISE EXCEPTION 'Exact original late TikTok observation unavailable' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'Unbound TikTok phase' USING ERRCODE='23514'; END IF;
 n.request_digest:=encode(digest(convert_to(jsonb_build_object('protocol',n.protocol,'operationId',o.id,'snapshotDigest',o.snapshot_digest,'phaseId',n.id,'ordinal',n.ordinal,'version',n.operation_version,'fence',n.job_fence,'kind',n.kind,'actorId',n.actor_user_id,'recoveryEvidenceId',n.recovery_evidence_id,'fetchTokenHash',n.fetch_token_hash,'fetchExpiresAt',n.fetch_expires_at)::text,'UTF8'),'sha256'),'hex');
 RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v2_check_outcome(n publishing_pilot_post_outcomes) RETURNS publishing_pilot_post_outcomes LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations;p publishing_pilot_post_phases;source_phase publishing_pilot_post_phases;j publishing_jobs;s publishing_placement_snapshots;c jsonb;known jsonb;
BEGIN
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=n.workspace_id AND id=n.operation_id;
 SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=o.workspace_id AND id=o.job_id;
 SELECT * INTO STRICT s FROM publishing_placement_snapshots WHERE workspace_id=o.workspace_id AND placement_id=o.placement_id AND revision=o.placement_revision;
 c:=publishing_tiktok_snapshot_context(s.provider_options);
 IF n.protocol<>o.protocol OR o.protocol<>'pilot_publishing_post_v2' OR o.final_outcome_id IS NOT NULL OR n.producer_version<>o.version+1 OR NOT publishing_post_v2_assert_bound(o.workspace_id,o.id) THEN RAISE EXCEPTION 'Original TikTok outcome binding/version mismatch' USING ERRCODE='23514'; END IF;
 IF n.kind IN ('cancelled','unsent') THEN
  IF o.provider_operation_id IS NOT NULL OR o.sealed_session IS NOT NULL OR o.remote_id IS NOT NULL OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=o.id AND kind<>'creator_check') OR n.phase_id IS NOT NULL OR n.job_fence<>j.fence OR j.status<>'complete' OR j.lease_until IS NOT NULL OR (n.kind='cancelled' AND (n.reason<>'cancelled_before_content' OR j.reason IS NULL OR j.reason NOT IN ('cancelled_by_member','rescheduled_before_content') OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=n.actor_user_id))) OR (n.kind='unsent' AND (n.actor_user_id IS NOT NULL OR j.reason IS DISTINCT FROM n.reason OR NOT ((n.reason='authority_revoked' AND NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=o.initiator_user_id)) OR (n.reason='grant_revoked' AND EXISTS(SELECT 1 FROM billing_pilot_grants WHERE id=o.grant_id AND state='revoked')) OR (n.reason='schedule_overdue' AND j.execution_deadline<=clock_timestamp())))) THEN RAISE EXCEPTION 'TikTok cleanup cannot clear initialized/unknown content' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=n.workspace_id AND operation_id=o.id AND id=n.phase_id;
  IF o.current_phase_id IS DISTINCT FROM n.phase_id OR o.state<>'dispatched' OR p.protocol<>o.protocol OR p.operation_version<>o.version OR p.job_fence<>n.job_fence OR j.fence<>n.job_fence OR j.status<>'leased' OR j.lease_until IS NULL OR j.lease_until<=clock_timestamp() OR n.actor_user_id IS NOT NULL OR NOT ((p.kind='creator_check' AND n.kind IN ('creator','unknown','nonsubmitted')) OR (p.kind='initialize' AND n.kind IN ('session','unknown','nonsubmitted')) OR (p.kind IN ('probe','verify') AND n.kind IN ('processing','public','unknown','nonsubmitted')) OR (p.kind='recover' AND (n.kind IN ('session','public') OR (n.kind='unknown' AND n.reason='public_cardinality_unavailable')))) THEN RAISE EXCEPTION 'TikTok phase/outcome closed matrix mismatch' USING ERRCODE='23514'; END IF;
  source_phase:=p;
  IF p.kind='recover' THEN
   SELECT e.redacted_evidence->'outcome' INTO known FROM publishing_evidence_inbox e WHERE e.id=p.recovery_evidence_id AND e.workspace_id=o.workspace_id;
   SELECT q.* INTO STRICT source_phase FROM publishing_pilot_post_phases q JOIN publishing_evidence_inbox e ON e.workspace_id=q.workspace_id AND q.id::text=e.redacted_evidence->>'phaseId' WHERE e.id=p.recovery_evidence_id;
   IF known->>'kind' IS DISTINCT FROM n.kind OR known->'providerReceipt' IS DISTINCT FROM n.provider_receipt OR (known->>'remoteId') IS DISTINCT FROM n.remote_id OR (known->>'evidenceHash') IS DISTINCT FROM n.evidence_hash OR (known->>'sessionKeyId') IS DISTINCT FROM n.session_key_id OR decode(known->>'sealedSession','hex') IS DISTINCT FROM n.sealed_session THEN RAISE EXCEPTION 'Late original TikTok receipt changed' USING ERRCODE='23514'; END IF;
  END IF;
  IF n.kind='creator' THEN
   IF (SELECT count(*) FROM jsonb_object_keys(n.provider_receipt))<>3 OR NOT publishing_tiktok_creator_shape(n.provider_receipt->'creator') OR (n.provider_receipt->>'eligible')::boolean IS DISTINCT FROM publishing_tiktok_creator_eligible(n.provider_receipt->'creator',c->'consent',(c->>'durationMs')::bigint) OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=o.id AND kind='initialize') THEN RAISE EXCEPTION 'Actual latest creator eligibility mismatch' USING ERRCODE='23514'; END IF;
  ELSIF n.kind='session' THEN
   IF (SELECT count(*) FROM jsonb_object_keys(n.provider_receipt))<>4 OR o.provider_operation_id IS NOT NULL OR o.sealed_session IS NOT NULL OR o.remote_id IS NOT NULL OR source_phase.kind<>'initialize' OR n.provider_receipt->>'sourceTokenDigest' IS DISTINCT FROM source_phase.fetch_token_hash OR (n.provider_receipt->>'sourceExpiresAtMs')::bigint IS DISTINCT FROM (extract(epoch FROM source_phase.fetch_expires_at)*1000)::bigint THEN RAISE EXCEPTION 'Original accepted TikTok pull locator mismatch' USING ERRCODE='23514'; END IF;
  ELSIF n.kind IN ('processing','public') OR (n.kind='unknown' AND n.reason='public_cardinality_unavailable') THEN
   IF NOT publishing_tiktok_status_shape(n.provider_receipt,s.media_bytes) OR n.provider_receipt->>'publishId' IS DISTINCT FROM o.provider_operation_id THEN RAISE EXCEPTION 'Exact original TikTok status receipt mismatch' USING ERRCODE='23514'; END IF;
   IF (n.kind='public' AND (jsonb_array_length(n.provider_receipt->'publicIds')<>1 OR publishing_post_has_operation_cardinality_anomaly(o.workspace_id,o.id))) OR (n.reason='public_cardinality_unavailable' AND (source_phase.kind NOT IN ('probe','verify') OR (jsonb_array_length(n.provider_receipt->'publicIds')<2 AND NOT publishing_post_has_operation_cardinality_anomaly(o.workspace_id,o.id)))) THEN RAISE EXCEPTION 'Known direct cardinality anomaly cannot capture one/drop IDs' USING ERRCODE='23514'; END IF;
   IF n.kind='public' AND (n.remote_id IS DISTINCT FROM n.provider_receipt->'publicIds'->>0 OR n.evidence_hash IS DISTINCT FROM encode(digest(convert_to(n.provider_receipt::text,'UTF8'),'sha256'),'hex')) THEN RAISE EXCEPTION 'Actual public IDs/receipt digest mismatch' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_audit_events a WHERE a.id=n.audit_id AND a.workspace_id=n.workspace_id AND a.action='publishing.post.observed' AND a.target_type='publication_outcome' AND a.target_id=n.id::text AND a.metadata=jsonb_build_object('kind',n.kind) AND a.actor_user_id IS NOT DISTINCT FROM n.actor_user_id AND a.actor_kind=(CASE WHEN n.actor_user_id IS NULL THEN 'system' ELSE 'user' END)) THEN RAISE EXCEPTION 'Actual TikTok outcome audit missing' USING ERRCODE='23514'; END IF;
 n.result_hash:=publishing_post_outcome_hash(n);RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v2_check_operation(n publishing_pilot_post_operations,old_row publishing_pilot_post_operations,action text) RETURNS publishing_pilot_post_operations LANGUAGE plpgsql AS $$
DECLARE r publishing_pilot_post_outcomes;p publishing_pilot_post_phases;terminal boolean;expected_state text;
BEGIN
 IF action='DELETE' THEN RAISE EXCEPTION 'Permanent TikTok original operation' USING ERRCODE='23514'; END IF;
 IF action='INSERT' THEN
  IF n.protocol<>'pilot_publishing_post_v2' OR n.provider<>'tiktok' OR n.version<>1 OR n.state<>'ready' OR n.current_phase_id IS NOT NULL OR n.final_outcome_id IS NOT NULL OR n.remote_id IS NOT NULL OR n.provider_operation_id IS NOT NULL OR n.sealed_session IS NOT NULL OR n.session_key_id IS NOT NULL OR n.next_offset<>0 OR n.observer_user_id IS NOT NULL OR n.creation_transaction_id<>txid_current() OR NOT publishing_post_v2_assert_admission(n.workspace_id,n.initiator_user_id,n.job_id,n.placement_id,n.placement_revision,n.snapshot_digest,n.audit_id) OR NOT EXISTS(SELECT 1 FROM publishing_accounts a JOIN publishing_placement_snapshots s ON s.workspace_id=a.workspace_id AND s.placement_id=n.placement_id AND s.revision=n.placement_revision WHERE a.workspace_id=n.workspace_id AND a.id=n.account_id AND a.provider='tiktok' AND a.revision=n.account_revision AND a.provider_subject=n.provider_subject AND a.credential_id=n.credential_id AND n.creator_receipt_id::text=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptId') THEN RAISE EXCEPTION 'Invalid original TikTok admission' USING ERRCODE='23514'; END IF;
  RETURN n;
 END IF;
 IF (to_jsonb(n)-ARRAY['version','state','current_phase_id','final_outcome_id','remote_id','sealed_session','session_key_id','observer_user_id','provider_operation_id','updated_at']) IS DISTINCT FROM (to_jsonb(old_row)-ARRAY['version','state','current_phase_id','final_outcome_id','remote_id','sealed_session','session_key_id','observer_user_id','provider_operation_id','updated_at']) OR old_row.final_outcome_id IS NOT NULL OR n.version<>old_row.version+1 THEN RAISE EXCEPTION 'Immutable original TikTok binding/version' USING ERRCODE='23514'; END IF;
 IF n.observer_user_id IS DISTINCT FROM old_row.observer_user_id THEN
  IF n.observer_user_id IS NULL OR n.state IS DISTINCT FROM old_row.state OR n.current_phase_id IS DISTINCT FROM old_row.current_phase_id OR n.final_outcome_id IS DISTINCT FROM old_row.final_outcome_id OR n.remote_id IS DISTINCT FROM old_row.remote_id OR n.provider_operation_id IS DISTINCT FROM old_row.provider_operation_id OR n.sealed_session IS DISTINCT FROM old_row.sealed_session OR n.session_key_id IS DISTINCT FROM old_row.session_key_id OR NOT EXISTS(SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id JOIN identity_audit_events a ON a.workspace_id=w.id AND a.actor_user_id=w.owner_user_id AND a.action='publishing.post.adopted' AND a.target_type='publication_operation' AND a.target_id=n.id::text AND a.metadata='{}'::jsonb WHERE w.id=n.workspace_id AND w.owner_user_id=n.observer_user_id) THEN RAISE EXCEPTION 'Invalid observe-only TikTok adoption' USING ERRCODE='23514'; END IF;
  RETURN n;
 END IF;
 IF n.current_phase_id IS DISTINCT FROM old_row.current_phase_id THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=n.workspace_id AND operation_id=n.id AND id=n.current_phase_id;
  IF p.protocol<>n.protocol OR p.operation_version<>n.version OR n.state<>'dispatched' OR n.final_outcome_id IS NOT NULL OR n.remote_id IS DISTINCT FROM old_row.remote_id OR n.provider_operation_id IS DISTINCT FROM old_row.provider_operation_id OR n.sealed_session IS DISTINCT FROM old_row.sealed_session OR n.session_key_id IS DISTINCT FROM old_row.session_key_id THEN RAISE EXCEPTION 'Invalid durable TikTok dispatch transition' USING ERRCODE='23514'; END IF;
  RETURN n;
 END IF;
 SELECT * INTO STRICT r FROM publishing_pilot_post_outcomes WHERE workspace_id=n.workspace_id AND operation_id=n.id AND producer_version=n.version;
 IF r.protocol<>n.protocol OR (r.kind NOT IN ('cancelled','unsent') AND r.phase_id IS DISTINCT FROM old_row.current_phase_id) THEN RAISE EXCEPTION 'Original TikTok outcome phase changed' USING ERRCODE='23514'; END IF;
 terminal:=r.kind IN ('public','cancelled','unsent') OR (r.kind='creator' AND r.provider_receipt->>'eligible'='false') OR (r.kind='nonsubmitted' AND EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE id=r.phase_id AND kind='initialize'));
 expected_state:=CASE WHEN r.kind='public' THEN 'published' WHEN r.kind='cancelled' THEN 'cancelled' WHEN terminal THEN 'failed' WHEN r.kind IN ('creator','session','processing') THEN 'ready' ELSE 'unknown' END;
 IF n.state<>expected_state OR n.final_outcome_id IS DISTINCT FROM (CASE WHEN terminal THEN r.id ELSE NULL END) OR n.remote_id IS DISTINCT FROM (CASE WHEN r.kind='public' THEN r.remote_id ELSE old_row.remote_id END) OR n.provider_operation_id IS DISTINCT FROM (CASE WHEN r.kind='session' THEN r.provider_receipt->>'publishId' ELSE old_row.provider_operation_id END) OR n.sealed_session IS DISTINCT FROM (CASE WHEN r.kind='session' THEN r.sealed_session ELSE old_row.sealed_session END) OR n.session_key_id IS DISTINCT FROM (CASE WHEN r.kind='session' THEN r.session_key_id ELSE old_row.session_key_id END) THEN RAISE EXCEPTION 'Closed TikTok outcome transition mismatch' USING ERRCODE='23514'; END IF;
 RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v2_assert_terminal(w uuid,op uuid,result uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE o publishing_pilot_post_operations;r publishing_pilot_post_outcomes;p publishing_pilot_post_phases;
BEGIN
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op;
 SELECT * INTO STRICT r FROM publishing_pilot_post_outcomes WHERE workspace_id=w AND operation_id=op AND id=result;
 IF o.protocol<>'pilot_publishing_post_v2' OR r.protocol<>o.protocol OR NOT publishing_post_v2_assert_bound(w,op) OR o.final_outcome_id IS DISTINCT FROM result OR o.version<>r.producer_version OR r.result_hash<>publishing_post_outcome_hash(r) THEN RAISE EXCEPTION 'Original TikTok terminal proof mismatch' USING ERRCODE='23514'; END IF;
 IF r.kind='public' AND o.state='published' AND r.remote_id=o.remote_id AND NOT publishing_post_has_operation_cardinality_anomaly(w,op) THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND id=r.phase_id;
  IF p.kind IN ('probe','verify','recover') AND r.job_fence=p.job_fence AND r.producer_version=p.operation_version+1 AND r.provider_receipt->>'publishId'=o.provider_operation_id AND jsonb_array_length(r.provider_receipt->'publicIds')=1 THEN RETURN 'capture'; END IF;
 ELSIF r.kind IN ('cancelled','unsent') AND o.state=(CASE WHEN r.kind='cancelled' THEN 'cancelled' ELSE 'failed' END) AND r.phase_id IS NULL AND o.provider_operation_id IS NULL AND o.sealed_session IS NULL AND o.remote_id IS NULL AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=op AND kind<>'creator_check') THEN RETURN 'release';
 ELSIF r.phase_id IS NOT NULL THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND id=r.phase_id;
  IF o.state='failed' AND r.job_fence=p.job_fence AND r.producer_version=p.operation_version+1 AND o.provider_operation_id IS NULL AND o.sealed_session IS NULL AND o.remote_id IS NULL AND ((r.kind='creator' AND p.kind='creator_check' AND r.provider_receipt->>'eligible'='false' AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=op AND kind='initialize')) OR (r.kind='nonsubmitted' AND p.kind='initialize' AND (SELECT count(*) FROM publishing_pilot_post_phases WHERE operation_id=op AND kind='initialize')=1 AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE operation_id=op AND kind NOT IN ('creator_check','initialize')))) THEN RETURN 'release'; END IF;
 END IF;
 RAISE EXCEPTION 'Unknown/accepted/nonpublic/multiple delivery remains held' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v2_check_late(n publishing_evidence_inbox) RETURNS publishing_evidence_inbox LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations;p publishing_pilot_post_phases;s publishing_placement_snapshots;r jsonb;valid boolean;
BEGIN
 SELECT op.* INTO STRICT o FROM publishing_pilot_post_operations op WHERE op.workspace_id=n.workspace_id AND op.job_id=n.job_id AND op.id::text=n.redacted_evidence->>'operationId' AND op.protocol='pilot_publishing_post_v2';
 SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND id::text=n.redacted_evidence->>'phaseId' AND job_fence=n.fence;
 SELECT * INTO STRICT s FROM publishing_placement_snapshots WHERE workspace_id=o.workspace_id AND placement_id=o.placement_id AND revision=o.placement_revision;
 r:=n.redacted_evidence->'outcome';
 IF (SELECT count(*) FROM jsonb_object_keys(n.redacted_evidence))<>4 OR octet_length(n.redacted_evidence::text)>40000 OR (SELECT count(*) FROM publishing_evidence_inbox WHERE workspace_id=o.workspace_id AND job_id=o.job_id AND redacted_evidence->>'protocol'='pilot_publication_late_v2')>=100 THEN RAISE EXCEPTION 'Bounded original late TikTok observation required' USING ERRCODE='23514'; END IF;
 valid:=false;
 IF p.kind='initialize' AND r->>'kind'='session' THEN
  valid:=(SELECT count(*)=4 FROM jsonb_object_keys(r)) AND r->>'sealedSession' ~ '^[a-f0-9]+$' AND length(r->>'sealedSession') BETWEEN 58 AND 32768 AND length(r->>'sealedSession')%2=0 AND r->>'sessionKeyId' ~ '^[A-Za-z0-9._-]{1,64}$' AND (SELECT count(*)=4 FROM jsonb_object_keys(r->'providerReceipt')) AND r->'providerReceipt'->>'protocol'='tiktok_direct_session_v1' AND length(r->'providerReceipt'->>'publishId') BETWEEN 1 AND 64 AND r->'providerReceipt'->>'sourceTokenDigest'=p.fetch_token_hash AND (r->'providerReceipt'->>'sourceExpiresAtMs')::bigint=(extract(epoch FROM p.fetch_expires_at)*1000)::bigint;
 ELSIF p.kind IN ('probe','verify') AND r->>'kind' IN ('public','unknown') THEN
  valid:=publishing_tiktok_status_shape(r->'providerReceipt',s.media_bytes) AND r->'providerReceipt'->>'publishId'=o.provider_operation_id AND r->'providerReceipt'->>'status'='PUBLISH_COMPLETE' AND ((r->>'kind'='public' AND (SELECT count(*)=4 FROM jsonb_object_keys(r)) AND jsonb_array_length(r->'providerReceipt'->'publicIds')=1 AND r->>'remoteId'=r->'providerReceipt'->'publicIds'->>0 AND r->>'evidenceHash'=encode(digest(convert_to((r->'providerReceipt')::text,'UTF8'),'sha256'),'hex')) OR (r->>'kind'='unknown' AND (SELECT count(*)=3 FROM jsonb_object_keys(r)) AND r->>'reason'='public_cardinality_unavailable' AND (jsonb_array_length(r->'providerReceipt'->'publicIds')>=2 OR publishing_post_has_operation_cardinality_anomaly(o.workspace_id,o.id))));
 END IF;
 IF valid IS NOT TRUE THEN RAISE EXCEPTION 'Late evidence does not belong to exact original TikTok phase' USING ERRCODE='23514'; END IF;
 n.evidence_digest:=encode(digest(convert_to(n.redacted_evidence::text,'UTF8'),'sha256'),'hex');RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v2_assert_admission(w uuid,a uuid,jid uuid,pid uuid,rev integer,d text,aid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (
 SELECT 1 FROM publishing_jobs j
 JOIN publishing_placements p ON p.workspace_id=j.workspace_id AND p.id=j.placement_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=rev
 JOIN publishing_reviews r ON r.workspace_id=s.workspace_id AND r.placement_id=s.placement_id AND r.revision=s.revision AND r.approved_digest=s.snapshot_digest
 JOIN publishing_accounts ac ON ac.workspace_id=s.workspace_id AND ac.id=s.account_id
 JOIN publishing_credential_vault v ON v.workspace_id=ac.workspace_id AND v.id=ac.credential_id
 JOIN creative_distribution_retentions t ON t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision AND t.media_id=s.media_id
 JOIN identity_audit_events x ON x.workspace_id=j.workspace_id AND x.id=aid
 JOIN publishing_tiktok_creator_reviews cr ON cr.workspace_id=s.workspace_id AND cr.id::text=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptId'
 JOIN identity_memberships m ON m.workspace_id=j.workspace_id AND m.user_id=a
 WHERE j.workspace_id=w AND j.id=jid AND p.id=pid AND coalesce(s.review_author_user_id,CASE WHEN s.revision=1 THEN p.created_by END)=a AND r.reviewer_id=a AND j.initiator_user_id=a
 AND p.current_revision=rev AND p.approved_digest=d AND p.state='scheduled' AND j.snapshot_digest=d AND s.snapshot_digest=d AND j.placement_revision=rev
 AND j.job_kind='publish' AND j.status='ready' AND j.fence=0 AND j.attempts=0 AND j.effect_started_at IS NULL AND j.lease_until IS NULL
 AND j.not_before=s.scheduled_at AND j.execution_deadline=s.scheduled_at+interval '15 minutes' AND NOT p.automation_requested
 AND cr.actor_user_id=a AND cr.account_id=ac.id AND cr.account_revision=ac.revision AND cr.credential_id=v.id AND cr.credential_revision=v.revision AND cr.credential_fingerprint=encode(digest(v.sealed_payload,'sha256'),'hex') AND cr.expires_at>clock_timestamp() AND cr.result_hash=publishing_tiktok_creator_hash(cr) AND cr.result_hash=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptDigest' AND publishing_tiktok_creator_eligible(cr.creator,publishing_tiktok_snapshot_context(s.provider_options)->'consent',(publishing_tiktok_snapshot_context(s.provider_options)->>'durationMs')::bigint)
 AND s.mode='tiktok_direct' AND s.audience='public' AND s.asset_version IS NOT NULL AND s.account_source_version IS NOT NULL
 AND ac.granted_scopes @> ARRAY['video.publish']::text[]
 AND ac.provider='tiktok' AND ac.status='connected' AND ac.mode_capabilities->>'tiktok_direct'='true'
 AND v.purpose='publishing' AND v.provider='tiktok' AND v.subject_ref=ac.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds'
 AND t.released_at IS NULL AND t.media_version::text=s.asset_version AND t.object_version=s.immutable_object_version
 AND t.execution_approval_id=s.execution_approval_id AND t.checksum_sha256=s.media_sha256 AND t.byte_size=s.media_bytes AND t.content_type='video/mp4'
 AND x.actor_user_id=a AND x.actor_kind='user' AND x.action='publishing.post.confirmed' AND x.target_type='publication_job' AND x.target_id=jid::text AND x.metadata=jsonb_build_object('revision',rev)
 )
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v2_assert_bound(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (
 SELECT 1 FROM publishing_pilot_post_operations o
 JOIN publishing_jobs j ON j.id=o.job_id AND j.workspace_id=o.workspace_id AND j.placement_id=o.placement_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision AND s.snapshot_digest=o.snapshot_digest
 JOIN publishing_reviews v ON v.workspace_id=s.workspace_id AND v.placement_id=s.placement_id AND v.revision=s.revision AND v.approved_digest=s.snapshot_digest
 JOIN billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id AND r.grant_id=o.grant_id AND r.producer='publishing'
 JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.workspace_id=o.workspace_id AND l.meter='publishing.posts' AND l.requested=1
 JOIN billing_pilot_grants g ON g.id=o.grant_id AND g.workspace_id=o.workspace_id
 JOIN identity_audit_events a ON a.id=o.audit_id AND a.workspace_id=o.workspace_id
 WHERE o.workspace_id=w AND o.id=op AND o.protocol='pilot_publishing_post_v2'
 AND v.reviewer_id=o.initiator_user_id AND j.initiator_user_id=o.initiator_user_id AND j.placement_revision=o.placement_revision AND j.snapshot_digest=o.snapshot_digest
 AND r.operation_id=o.id AND r.job_or_resource_id=o.job_id::text AND r.idempotency_key=o.job_id::text AND r.intent_hash=o.intent_hash AND r.policy_hash=o.policy_hash AND g.policy_hash=o.policy_hash
 AND r.intent_json=jsonb_build_object('protocol','pilot_publishing_post_v2','workspaceId',w::text,'actorId',o.initiator_user_id::text,'operationId',op::text,'jobId',o.job_id::text,'placementId',o.placement_id::text,'revision',o.placement_revision,'snapshotDigest',o.snapshot_digest,'auditId',o.audit_id::text)
 AND a.actor_user_id=o.initiator_user_id AND a.actor_kind='user' AND a.action='publishing.post.confirmed' AND a.target_type='publication_job' AND a.target_id=o.job_id::text AND a.metadata=jsonb_build_object('revision',o.placement_revision)
 AND o.provider='tiktok' AND o.creator_receipt_id::text=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptId' AND EXISTS(SELECT 1 FROM publishing_tiktok_creator_reviews cr WHERE cr.workspace_id=w AND cr.id=o.creator_receipt_id AND cr.actor_user_id=o.initiator_user_id AND cr.account_id=o.account_id AND cr.account_revision=o.account_revision AND cr.credential_id=o.credential_id AND cr.result_hash=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptDigest' AND cr.result_hash=publishing_tiktok_creator_hash(cr))
 AND s.account_id=o.account_id AND s.mode='tiktok_direct' AND s.audience='public'
 )
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_assert_admission(w uuid,a uuid,jid uuid,pid uuid,rev integer,d text,aid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN publishing_post_has_cardinality_anomaly(w) THEN false ELSE CASE WHEN EXISTS(SELECT 1 FROM publishing_placement_snapshots WHERE workspace_id=w AND placement_id=pid AND revision=rev AND mode='tiktok_direct') THEN publishing_post_v2_assert_admission(w,a,jid,pid,rev,d,aid) ELSE EXISTS (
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
 ) END END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_assert_bound(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op AND protocol='pilot_publishing_post_v2') THEN publishing_post_v2_assert_bound(w,op) ELSE EXISTS (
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
 ) END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_outcome_hash(r publishing_pilot_post_outcomes) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE WHEN r.protocol='pilot_publishing_post_v2' THEN encode(digest(convert_to((to_jsonb(r)-ARRAY['result_hash','created_at'])::text,'UTF8'),'sha256'),'hex') ELSE encode(digest(convert_to(jsonb_build_object('id',r.id,'workspace_id',r.workspace_id,'operation_id',r.operation_id,'phase_id',r.phase_id,'producer_version',r.producer_version,'job_fence',r.job_fence,'kind',r.kind,'reason',r.reason,'remote_id',r.remote_id,'next_offset',r.next_offset,'sealed_session',encode(r.sealed_session,'hex'),'session_key_id',r.session_key_id,'evidence_hash',r.evidence_hash,'actor_user_id',r.actor_user_id,'audit_id',r.audit_id)::text,'UTF8'),'sha256'),'hex') END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_operation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r publishing_pilot_post_outcomes; p publishing_pilot_post_phases;
BEGIN
 IF TG_OP<>'DELETE' AND NEW.protocol='pilot_publishing_post_v2' THEN RETURN publishing_post_v2_check_operation(NEW,OLD,TG_OP); END IF;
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
CREATE OR REPLACE FUNCTION publishing_post_phase_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations; j publishing_jobs; last_ordinal integer;
BEGIN
 IF TG_OP='INSERT' AND NEW.protocol='pilot_publishing_post_v2' THEN RETURN publishing_post_v2_check_phase(NEW); END IF;
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable publication phase' USING ERRCODE='23514'; END IF;
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
 IF o.protocol<>'pilot_publishing_post_v1' THEN RAISE EXCEPTION 'Cross-protocol publication writer' USING ERRCODE='23514'; END IF;
 IF NEW.kind IN ('initialize','upload') AND publishing_post_has_cardinality_anomaly(o.workspace_id) THEN RAISE EXCEPTION 'Known public cardinality anomaly blocks new content' USING ERRCODE='23514'; END IF;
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
CREATE OR REPLACE FUNCTION publishing_post_outcome_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations; p publishing_pilot_post_phases; j publishing_jobs;
BEGIN
 IF TG_OP='INSERT' AND NEW.protocol='pilot_publishing_post_v2' THEN RETURN publishing_post_v2_check_outcome(NEW); END IF;
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable publication outcome' USING ERRCODE='23514'; END IF;
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
 IF o.protocol<>'pilot_publishing_post_v1' THEN RAISE EXCEPTION 'Cross-protocol publication writer' USING ERRCODE='23514'; END IF;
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
CREATE OR REPLACE FUNCTION publishing_post_assert_terminal(w uuid,op uuid,result uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE o publishing_pilot_post_operations; r publishing_pilot_post_outcomes; p publishing_pilot_post_phases;
BEGIN
 IF EXISTS(SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op AND protocol='pilot_publishing_post_v2') THEN RETURN publishing_post_v2_assert_terminal(w,op,result); END IF;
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
CREATE OR REPLACE FUNCTION publishing_post_late_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') AND OLD.redacted_evidence->>'protocol'='pilot_publication_late_v2' THEN RAISE EXCEPTION 'Immutable original TikTok late evidence' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND NEW.redacted_evidence->>'protocol'='pilot_publication_late_v2' THEN RETURN publishing_post_v2_check_late(NEW); END IF;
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
