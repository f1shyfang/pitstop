CREATE TABLE creative_instagram_copy_preparations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,actor_id uuid NOT NULL,request_key uuid NOT NULL,
 source_media_id uuid NOT NULL,source_media_version integer NOT NULL CHECK(source_media_version>0),
 source_object_version text NOT NULL,source_checksum_sha256 text NOT NULL CHECK(source_checksum_sha256~'^[0-9a-f]{64}$'),
 source_bytes bigint NOT NULL CHECK(source_bytes BETWEEN 1 AND 52428800),output_media_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN('encoding','uploading','ready','unknown','failed','capacity_denied')),
 lease_token uuid NOT NULL,fence bigint NOT NULL CHECK(fence>0),lease_until timestamptz NOT NULL,
 normalized_checksum_sha256 text,normalized_bytes bigint,technical_facts jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
 UNIQUE(workspace_id,id),UNIQUE(workspace_id,actor_id,request_key),UNIQUE(workspace_id,output_media_id),
 FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id),
 FOREIGN KEY(actor_id) REFERENCES users(id),
 FOREIGN KEY(workspace_id,source_media_id) REFERENCES creative_media(workspace_id,id),
 CHECK(source_media_id<>output_media_id),
 CHECK(((state IN('encoding','failed') AND normalized_checksum_sha256 IS NULL AND normalized_bytes IS NULL AND technical_facts IS NULL)
 OR(state IN('uploading','ready','unknown','capacity_denied') AND normalized_checksum_sha256~'^[0-9a-f]{64}$' AND normalized_bytes BETWEEN 1 AND 52428800 AND jsonb_typeof(technical_facts)='object')) IS TRUE)
);
CREATE TABLE creative_instagram_technical_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,preparation_id uuid NOT NULL UNIQUE,
 media_id uuid NOT NULL,media_version integer NOT NULL CHECK(media_version>0),
 object_version_digest text NOT NULL CHECK(object_version_digest~'^[0-9a-f]{64}$'),
 checksum_sha256 text NOT NULL CHECK(checksum_sha256~'^[0-9a-f]{64}$'),byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 52428800),
 source_media_id uuid NOT NULL,source_media_version integer NOT NULL CHECK(source_media_version>0),
 source_checksum_sha256 text NOT NULL CHECK(source_checksum_sha256~'^[0-9a-f]{64}$'),
 encoder_policy text NOT NULL CHECK(encoder_policy='creative-instagram-h264-copy-v1'),technical_facts jsonb NOT NULL,
 technical_digest text NOT NULL CHECK(technical_digest~'^[0-9a-f]{64}$'),audit_event_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
 UNIQUE(workspace_id,id),UNIQUE(workspace_id,media_id,media_version),
 FOREIGN KEY(workspace_id,preparation_id) REFERENCES creative_instagram_copy_preparations(workspace_id,id),
 FOREIGN KEY(workspace_id,media_id) REFERENCES creative_media(workspace_id,id),
 FOREIGN KEY(workspace_id,source_media_id) REFERENCES creative_media(workspace_id,id),
 FOREIGN KEY(audit_event_id) REFERENCES identity_audit_events(id),
 CHECK(media_id<>source_media_id)
);
CREATE FUNCTION creative_instagram_facts_valid(f jsonb,source_hash text,output_hash text,output_bytes bigint) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT (jsonb_typeof(f)='object' AND (SELECT count(*) FROM jsonb_object_keys(f))=25
 AND f->>'protocol'='creative_instagram_technical_v1' AND f->>'policy'='creative-instagram-h264-copy-v1'
 AND f->>'sourceSha256'=source_hash AND f->>'outputSha256'=output_hash AND f->'byteSize'=to_jsonb(output_bytes)
 AND f->'width'='720'::jsonb AND f->'height'='1280'::jsonb AND CASE WHEN f->>'durationMs'~'^[0-9]{4,6}$' THEN (f->>'durationMs')::numeric BETWEEN 3000 AND 180100 ELSE false END
 AND f->'frameRateNumerator'='30'::jsonb AND f->'frameRateDenominator'='1'::jsonb
 AND f->>'videoCodec'='h264' AND f->>'pixelFormat'='yuv420p' AND f->'progressive'='true'::jsonb AND f->'closedGop'='true'::jsonb
 AND f->>'bitrateMode'='trusted_encoder_crf_vbr' AND f->'videoMaxBitrate'='8000000'::jsonb
 AND f->>'audioCodec'='aac' AND f->'audioSampleRate'='48000'::jsonb AND f->'audioChannels'='2'::jsonb AND f->'audioTargetBitrate'='128000'::jsonb
 AND f->'frontMoov'='true'::jsonb AND f->'noEditLists'='true'::jsonb
 AND f->>'encoderBinarySha256'~'^[0-9a-f]{64}$' AND length(f->>'encoderVersion') BETWEEN 1 AND 300
 AND f->>'commandDigest'~'^[0-9a-f]{64}$') IS TRUE
$$;
CREATE FUNCTION creative_instagram_preparation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m creative_media%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Instagram preparation is retained' USING ERRCODE='23514'; END IF;
 IF NEW.lease_until>clock_timestamp()+interval '50 seconds' OR NEW.updated_at>clock_timestamp() THEN RAISE EXCEPTION 'Instagram preparation lease exceeds bounded invocation' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
  IF (NEW.lease_token,NEW.fence,NEW.lease_until) IS DISTINCT FROM (OLD.lease_token,OLD.fence,OLD.lease_until) AND (OLD.lease_until>clock_timestamp() OR NEW.fence<>OLD.fence+1 OR NEW.lease_token=OLD.lease_token OR NEW.state<>OLD.state) THEN RAISE EXCEPTION 'Instagram preparation reclaim lacks expired original lease' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.workspace_id,NEW.actor_id,NEW.request_key,NEW.source_media_id,NEW.source_media_version,NEW.source_object_version,NEW.source_checksum_sha256,NEW.source_bytes,NEW.output_media_id,NEW.created_at,NEW.creation_transaction_id)
   IS DISTINCT FROM(OLD.id,OLD.workspace_id,OLD.actor_id,OLD.request_key,OLD.source_media_id,OLD.source_media_version,OLD.source_object_version,OLD.source_checksum_sha256,OLD.source_bytes,OLD.output_media_id,OLD.created_at,OLD.creation_transaction_id)
   OR OLD.state IN('ready','failed','capacity_denied') OR NEW.fence<OLD.fence OR NEW.fence>OLD.fence+1 OR NEW.lease_until<=clock_timestamp()
   OR (OLD.technical_facts IS NOT NULL AND (NEW.technical_facts,NEW.normalized_checksum_sha256,NEW.normalized_bytes) IS DISTINCT FROM(OLD.technical_facts,OLD.normalized_checksum_sha256,OLD.normalized_bytes))
   THEN RAISE EXCEPTION 'Instagram preparation binding is immutable' USING ERRCODE='23514'; END IF;
  IF NOT ((OLD.state='encoding' AND NEW.state IN('encoding','uploading','failed')) OR (OLD.state='uploading' AND NEW.state IN('ready','unknown','capacity_denied')) OR (OLD.state='unknown' AND NEW.state='ready') OR (OLD.state IN('uploading','unknown') AND NEW.state=OLD.state AND OLD.lease_until<=clock_timestamp() AND NEW.fence=OLD.fence+1))
   THEN RAISE EXCEPTION 'Invalid Instagram preparation transition' USING ERRCODE='23514'; END IF;
 ELSE
  NEW.creation_transaction_id:=txid_current();
  IF NEW.state<>'encoding' OR NEW.fence<>1 OR NEW.lease_until<=clock_timestamp() OR NEW.created_at>clock_timestamp() THEN RAISE EXCEPTION 'Invalid Instagram preparation birth' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.state='capacity_denied' THEN
  IF TG_OP<>'UPDATE' OR OLD.state<>'uploading' OR NEW.fence<>OLD.fence OR NEW.lease_token<>OLD.lease_token
   OR EXISTS(SELECT 1 FROM creative_media WHERE workspace_id=NEW.workspace_id AND id=NEW.output_media_id)
   OR EXISTS(SELECT 1 FROM billing_pilot_reservations WHERE workspace_id=NEW.workspace_id AND producer='creative' AND job_or_resource_id=NEW.output_media_id::text)
   OR NOT EXISTS(SELECT 1 FROM billing_pilot_grants g JOIN billing_pilot_policies policy ON policy.policy_version=g.policy_version AND policy.policy_hash=g.policy_hash JOIN billing_pilot_usage u ON u.grant_id=g.id AND u.workspace_id=g.workspace_id WHERE g.workspace_id=NEW.workspace_id AND g.policy_version='mvp-free-pilot-v1' AND g.state='active' AND g.revoked_at IS NULL AND u.meter='storage.bytes' AND u.meter_kind='capacity' AND u.totals_state='verified' AND u.meter_limit::text=policy.policy_document->'meters'->'storage.bytes'->>'limit' AND u.used+u.held+NEW.normalized_bytes>u.meter_limit)
   THEN RAISE EXCEPTION 'Instagram capacity denial requires original definite nonadmission proof' USING ERRCODE='23514'; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.actor_id) THEN RAISE EXCEPTION 'Instagram preparation current member missing' USING ERRCODE='23514'; END IF;
 SELECT * INTO m FROM creative_media WHERE workspace_id=NEW.workspace_id AND id=NEW.source_media_id;
 IF m.id IS NULL OR m.version<>NEW.source_media_version OR m.storage_version IS DISTINCT FROM NEW.source_object_version OR m.checksum_sha256 IS DISTINCT FROM NEW.source_checksum_sha256 OR m.byte_size IS DISTINCT FROM NEW.source_bytes OR m.status<>'ready' OR m.upload_state<>'complete' OR m.quota_state<>'committed' OR m.mime IS NULL OR m.mime NOT IN('video/mp4','video/quicktime') OR m.context NOT IN('library','composer','custom') OR m.source_job_id IS NOT NULL THEN RAISE EXCEPTION 'Instagram preparation source changed' USING ERRCODE='23514'; END IF;
 IF NEW.technical_facts IS NOT NULL AND NOT creative_instagram_facts_valid(NEW.technical_facts,NEW.source_checksum_sha256,NEW.normalized_checksum_sha256,NEW.normalized_bytes) THEN RAISE EXCEPTION 'Instagram technical facts are invalid' USING ERRCODE='23514'; END IF;
 IF NEW.state='ready' AND NOT EXISTS(SELECT 1 FROM creative_instagram_technical_receipts WHERE workspace_id=NEW.workspace_id AND preparation_id=NEW.id) THEN RAISE EXCEPTION 'Instagram ready preparation requires receipt' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER creative_instagram_preparation_guard BEFORE INSERT OR UPDATE OR DELETE ON creative_instagram_copy_preparations FOR EACH ROW EXECUTE FUNCTION creative_instagram_preparation_guard();
CREATE FUNCTION creative_instagram_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p creative_instagram_copy_preparations%ROWTYPE; m creative_media%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Instagram technical receipt is immutable' USING ERRCODE='23514'; END IF;
 SELECT * INTO p FROM creative_instagram_copy_preparations WHERE workspace_id=NEW.workspace_id AND id=NEW.preparation_id;
 SELECT * INTO m FROM creative_media WHERE workspace_id=NEW.workspace_id AND id=NEW.media_id;
 IF p.id IS NULL OR p.state NOT IN('uploading','unknown') OR p.lease_until<=clock_timestamp() OR m.id IS NULL
 OR (NEW.media_id,NEW.source_media_id,NEW.source_media_version,NEW.source_checksum_sha256,NEW.checksum_sha256,NEW.byte_size,NEW.technical_facts)
 IS DISTINCT FROM(p.output_media_id,p.source_media_id,p.source_media_version,p.source_checksum_sha256,p.normalized_checksum_sha256,p.normalized_bytes,p.technical_facts)
 OR m.created_by<>p.actor_id OR m.version<>NEW.media_version OR m.status<>'ready' OR m.upload_state<>'complete' OR m.quota_state<>'committed' OR m.mime<>'video/mp4'
 OR m.byte_size IS DISTINCT FROM NEW.byte_size OR m.checksum_sha256 IS DISTINCT FROM NEW.checksum_sha256
 OR NEW.object_version_digest IS DISTINCT FROM encode(digest(m.storage_version,'sha256'),'hex')
 OR NOT creative_instagram_facts_valid(NEW.technical_facts,NEW.source_checksum_sha256,NEW.checksum_sha256,NEW.byte_size)
 OR NEW.technical_digest IS DISTINCT FROM encode(digest(NEW.technical_facts::text,'sha256'),'hex')
 OR NOT EXISTS(SELECT 1 FROM identity_audit_events a WHERE a.id=NEW.audit_event_id AND a.workspace_id=NEW.workspace_id AND a.actor_user_id=p.actor_id AND a.actor_kind='user' AND a.action='creative.media.instagram_copy.ready' AND a.target_type='media' AND a.target_id=NEW.media_id::text)
 THEN RAISE EXCEPTION 'Instagram receipt lacks exact producer completion' USING ERRCODE='23514'; END IF;
 NEW.creation_transaction_id:=txid_current();
 IF NEW.created_at>clock_timestamp() THEN RAISE EXCEPTION 'Instagram receipt future capture' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER creative_instagram_receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON creative_instagram_technical_receipts FOR EACH ROW EXECUTE FUNCTION creative_instagram_receipt_guard();
CREATE TRIGGER creative_instagram_receipt_truncate_guard BEFORE TRUNCATE ON creative_instagram_technical_receipts FOR EACH STATEMENT EXECUTE FUNCTION creative_instagram_receipt_guard();
CREATE TRIGGER creative_instagram_preparation_truncate_guard BEFORE TRUNCATE ON creative_instagram_copy_preparations FOR EACH STATEMENT EXECUTE FUNCTION creative_instagram_receipt_guard();

CREATE INDEX creative_instagram_preparation_source_idx ON creative_instagram_copy_preparations(workspace_id,source_media_id);
CREATE INDEX creative_instagram_preparation_actor_idx ON creative_instagram_copy_preparations(actor_id);
CREATE INDEX creative_instagram_receipt_source_idx ON creative_instagram_technical_receipts(workspace_id,source_media_id);
CREATE INDEX creative_instagram_receipt_audit_idx ON creative_instagram_technical_receipts(audit_event_id);

--> statement-breakpoint
ALTER TABLE creative_instagram_copy_preparations
 ADD COLUMN source_kind text NOT NULL DEFAULT 'uploaded' CHECK(source_kind IN('uploaded','generated')),
 ADD COLUMN parent_creative_version_id uuid,
 ADD COLUMN parent_source_job_id uuid,
 ADD COLUMN parent_quote_id uuid,
 ADD COLUMN parent_annotation_revision_id uuid,
 ADD COLUMN parent_provenance jsonb,
 ADD COLUMN parent_provenance_digest text,
 ADD CONSTRAINT creative_instagram_parent_variant_fk FOREIGN KEY(workspace_id,parent_creative_version_id) REFERENCES creative_variants(workspace_id,id),
 ADD CONSTRAINT creative_instagram_parent_job_fk FOREIGN KEY(workspace_id,parent_source_job_id) REFERENCES creative_jobs(workspace_id,id),
 ADD CONSTRAINT creative_instagram_parent_quote_fk FOREIGN KEY(workspace_id,parent_quote_id) REFERENCES creative_quotes(workspace_id,id),
 ADD CONSTRAINT creative_instagram_parent_annotation_fk FOREIGN KEY(workspace_id,parent_annotation_revision_id) REFERENCES creative_annotation_revisions(workspace_id,id),
 ADD CONSTRAINT creative_instagram_parent_closed_ck CHECK(((source_kind='uploaded' AND parent_creative_version_id IS NULL AND parent_source_job_id IS NULL AND parent_quote_id IS NULL AND parent_annotation_revision_id IS NULL AND parent_provenance IS NULL AND parent_provenance_digest IS NULL) OR (source_kind='generated' AND parent_creative_version_id IS NOT NULL AND parent_source_job_id IS NOT NULL AND parent_quote_id IS NOT NULL AND parent_annotation_revision_id IS NOT NULL AND jsonb_typeof(parent_provenance)='object' AND parent_provenance_digest~'^[0-9a-f]{64}$')) IS TRUE);
CREATE FUNCTION creative_instagram_parent_valid(p creative_instagram_copy_preparations) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id
 JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
 JOIN creative_variants v ON v.workspace_id=j.workspace_id AND v.id=p.parent_creative_version_id
 JOIN creative_creatives c ON c.workspace_id=v.workspace_id AND c.id=v.creative_id
 JOIN creative_annotation_revisions a ON a.workspace_id=v.workspace_id AND a.variant_id=v.id AND a.id=p.parent_annotation_revision_id
 WHERE p.source_kind='generated' AND m.workspace_id=p.workspace_id AND m.id=p.source_media_id
 AND m.version=p.source_media_version AND m.storage_version=p.source_object_version AND m.checksum_sha256=p.source_checksum_sha256 AND m.byte_size=p.source_bytes
 AND m.context='generated_output' AND m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed' AND m.mime='video/mp4'
 AND j.id=p.parent_source_job_id AND q.id=p.parent_quote_id AND j.execution_state='output_verified' AND j.settlement_state='captured'
 AND q.approved_at IS NOT NULL AND q.consumed_by_job_id=j.id AND q.input_hash=j.input_hash AND q.input_snapshot=j.input_snapshot
 AND j.input_snapshot->>'variantId'=v.id::text AND j.input_snapshot->>'creativeId'=c.id::text AND j.input_snapshot->>'annotationRevisionId'=a.id::text
 AND v.lifecycle<>'archived' AND c.archived_at IS NULL
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.result_manifest->'objects')='array' THEN j.result_manifest->'objects' ELSE '[]'::jsonb END) o
 WHERE o->>'assetId'=m.id::text AND o->>'objectKey'=m.object_key AND o->>'objectVersion'=m.storage_version AND o->>'mime'='video/mp4' AND o->'byteSize'=to_jsonb(m.byte_size) AND o->>'checksumSha256'=m.checksum_sha256)
 AND p.parent_provenance=jsonb_build_object('protocol','creative_instagram_generated_parent_v1','creativeVersionId',v.id::text,'sourceMediaId',m.id::text,'sourceAssetVersion',m.version::text,'sourceJobId',j.id::text,'quoteId',q.id::text,'quoteDigest',q.input_hash,'annotationRevisionId',a.id::text,'sourceRevision',a.revision,'mandatoryDisclosures',jsonb_build_array('synthetic_media'),'disclosurePolicyRevision',1,'checksumSha256',m.checksum_sha256,'objectVersionDigest',encode(digest(m.storage_version,'sha256'),'hex'),'byteSize',m.byte_size)
 AND p.parent_provenance_digest=encode(digest(p.parent_provenance::text,'sha256'),'hex'))
$$;

CREATE OR REPLACE FUNCTION creative_instagram_preparation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m creative_media%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Instagram preparation is retained' USING ERRCODE='23514'; END IF;
 IF NEW.lease_until>clock_timestamp()+interval '50 seconds' OR NEW.updated_at>clock_timestamp() THEN RAISE EXCEPTION 'Instagram preparation lease exceeds bounded invocation' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
  IF (NEW.lease_token,NEW.fence,NEW.lease_until) IS DISTINCT FROM (OLD.lease_token,OLD.fence,OLD.lease_until) AND (OLD.lease_until>clock_timestamp() OR NEW.fence<>OLD.fence+1 OR NEW.lease_token=OLD.lease_token OR NEW.state<>OLD.state) THEN RAISE EXCEPTION 'Instagram preparation reclaim lacks expired original lease' USING ERRCODE='23514'; END IF;
  IF (NEW.id,NEW.workspace_id,NEW.actor_id,NEW.request_key,NEW.source_media_id,NEW.source_media_version,NEW.source_object_version,NEW.source_checksum_sha256,NEW.source_bytes,NEW.output_media_id,NEW.created_at,NEW.creation_transaction_id,NEW.source_kind,NEW.parent_creative_version_id,NEW.parent_source_job_id,NEW.parent_quote_id,NEW.parent_annotation_revision_id,NEW.parent_provenance,NEW.parent_provenance_digest)
   IS DISTINCT FROM(OLD.id,OLD.workspace_id,OLD.actor_id,OLD.request_key,OLD.source_media_id,OLD.source_media_version,OLD.source_object_version,OLD.source_checksum_sha256,OLD.source_bytes,OLD.output_media_id,OLD.created_at,OLD.creation_transaction_id,OLD.source_kind,OLD.parent_creative_version_id,OLD.parent_source_job_id,OLD.parent_quote_id,OLD.parent_annotation_revision_id,OLD.parent_provenance,OLD.parent_provenance_digest)
   OR OLD.state IN('ready','failed','capacity_denied') OR NEW.fence<OLD.fence OR NEW.fence>OLD.fence+1 OR NEW.lease_until<=clock_timestamp()
   OR (OLD.technical_facts IS NOT NULL AND (NEW.technical_facts,NEW.normalized_checksum_sha256,NEW.normalized_bytes) IS DISTINCT FROM(OLD.technical_facts,OLD.normalized_checksum_sha256,OLD.normalized_bytes))
   THEN RAISE EXCEPTION 'Instagram preparation binding is immutable' USING ERRCODE='23514'; END IF;
  IF NOT ((OLD.state='encoding' AND NEW.state IN('encoding','uploading','failed')) OR (OLD.state='uploading' AND NEW.state IN('ready','unknown','capacity_denied')) OR (OLD.state='unknown' AND NEW.state='ready') OR (OLD.state IN('uploading','unknown') AND NEW.state=OLD.state AND OLD.lease_until<=clock_timestamp() AND NEW.fence=OLD.fence+1))
   THEN RAISE EXCEPTION 'Invalid Instagram preparation transition' USING ERRCODE='23514'; END IF;
 ELSE
  NEW.creation_transaction_id:=txid_current();
  IF NEW.state<>'encoding' OR NEW.fence<>1 OR NEW.lease_until<=clock_timestamp() OR NEW.created_at>clock_timestamp() THEN RAISE EXCEPTION 'Invalid Instagram preparation birth' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.state='capacity_denied' THEN
  IF TG_OP<>'UPDATE' OR OLD.state<>'uploading' OR NEW.fence<>OLD.fence OR NEW.lease_token<>OLD.lease_token
   OR EXISTS(SELECT 1 FROM creative_media WHERE workspace_id=NEW.workspace_id AND id=NEW.output_media_id)
   OR EXISTS(SELECT 1 FROM billing_pilot_reservations WHERE workspace_id=NEW.workspace_id AND producer='creative' AND job_or_resource_id=NEW.output_media_id::text)
   OR NOT EXISTS(SELECT 1 FROM billing_pilot_grants g JOIN billing_pilot_policies policy ON policy.policy_version=g.policy_version AND policy.policy_hash=g.policy_hash JOIN billing_pilot_usage u ON u.grant_id=g.id AND u.workspace_id=g.workspace_id WHERE g.workspace_id=NEW.workspace_id AND g.policy_version='mvp-free-pilot-v1' AND g.state='active' AND g.revoked_at IS NULL AND u.meter='storage.bytes' AND u.meter_kind='capacity' AND u.totals_state='verified' AND u.meter_limit::text=policy.policy_document->'meters'->'storage.bytes'->>'limit' AND u.used+u.held+NEW.normalized_bytes>u.meter_limit)
   THEN RAISE EXCEPTION 'Instagram capacity denial requires original definite nonadmission proof' USING ERRCODE='23514'; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.actor_id) THEN RAISE EXCEPTION 'Instagram preparation current member missing' USING ERRCODE='23514'; END IF;
 SELECT * INTO m FROM creative_media WHERE workspace_id=NEW.workspace_id AND id=NEW.source_media_id;
 IF m.id IS NULL OR m.version<>NEW.source_media_version OR m.storage_version IS DISTINCT FROM NEW.source_object_version OR m.checksum_sha256 IS DISTINCT FROM NEW.source_checksum_sha256 OR m.byte_size IS DISTINCT FROM NEW.source_bytes OR m.status<>'ready' OR m.upload_state<>'complete' OR m.quota_state<>'committed' OR m.mime IS NULL OR m.mime NOT IN('video/mp4','video/quicktime') OR NOT ((NEW.source_kind='uploaded' AND m.context IN('library','composer','custom') AND m.source_job_id IS NULL) OR (NEW.source_kind='generated' AND creative_instagram_parent_valid(NEW))) THEN RAISE EXCEPTION 'Instagram preparation source changed' USING ERRCODE='23514'; END IF;
 IF NEW.technical_facts IS NOT NULL AND NOT creative_instagram_facts_valid(NEW.technical_facts,NEW.source_checksum_sha256,NEW.normalized_checksum_sha256,NEW.normalized_bytes) THEN RAISE EXCEPTION 'Instagram technical facts are invalid' USING ERRCODE='23514'; END IF;
 IF NEW.state='ready' AND NOT EXISTS(SELECT 1 FROM creative_instagram_technical_receipts WHERE workspace_id=NEW.workspace_id AND preparation_id=NEW.id) THEN RAISE EXCEPTION 'Instagram ready preparation requires receipt' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TABLE creative_instagram_copy_approvals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,
 protocol text NOT NULL CHECK(protocol='creative_instagram_derived_approval_v1'),
 preparation_id uuid NOT NULL,media_id uuid NOT NULL,media_version integer NOT NULL CHECK(media_version>0),
 technical_receipt_id uuid NOT NULL,technical_digest text NOT NULL CHECK(technical_digest~'^[0-9a-f]{64}$'),
 parent_provenance_digest text NOT NULL CHECK(parent_provenance_digest~'^[0-9a-f]{64}$'),
 creative_version_id uuid NOT NULL,variant_version integer NOT NULL CHECK(variant_version>0),
 annotation_revision_id uuid NOT NULL,annotation_revision integer NOT NULL CHECK(annotation_revision>0),annotation_head_version integer NOT NULL CHECK(annotation_head_version>0),
 actor_user_id uuid NOT NULL,actor_session_hash text NOT NULL CHECK(actor_session_hash~'^[0-9a-f]{64}$'),session_key_id text NOT NULL CHECK(session_key_id~'^[A-Za-z0-9._-]{1,64}$'),
 request_key uuid NOT NULL,request_digest text NOT NULL CHECK(request_digest~'^[0-9a-f]{64}$'),source_version text NOT NULL CHECK(source_version~'^[0-9a-f]{64}$'),
 approval_digest text NOT NULL CHECK(approval_digest~'^[0-9a-f]{64}$'),
 disclosure_policy_revision integer NOT NULL CHECK(disclosure_policy_revision>0),mandatory_disclosures jsonb NOT NULL CHECK(jsonb_typeof(mandatory_disclosures)='array'),
 audit_event_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
 UNIQUE(workspace_id,id),UNIQUE(workspace_id,actor_user_id,request_key),
 FOREIGN KEY(workspace_id,preparation_id) REFERENCES creative_instagram_copy_preparations(workspace_id,id),
 FOREIGN KEY(workspace_id,media_id) REFERENCES creative_media(workspace_id,id),
 FOREIGN KEY(workspace_id,technical_receipt_id) REFERENCES creative_instagram_technical_receipts(workspace_id,id),
 FOREIGN KEY(workspace_id,creative_version_id) REFERENCES creative_variants(workspace_id,id),
 FOREIGN KEY(workspace_id,creative_version_id,annotation_revision_id) REFERENCES creative_annotation_revisions(workspace_id,variant_id,id),
 FOREIGN KEY(actor_user_id) REFERENCES users(id),FOREIGN KEY(audit_event_id) REFERENCES identity_audit_events(id)
);
CREATE TABLE creative_instagram_copy_retentions (
 workspace_id uuid NOT NULL,placement_id uuid NOT NULL,placement_revision integer NOT NULL CHECK(placement_revision>0),
 media_id uuid NOT NULL,media_version integer NOT NULL CHECK(media_version>0),creative_version_id uuid NOT NULL,
 derived_approval_id uuid NOT NULL,technical_receipt_id uuid NOT NULL,technical_digest text NOT NULL CHECK(technical_digest~'^[0-9a-f]{64}$'),
 snapshot_digest text NOT NULL CHECK(snapshot_digest~'^[0-9a-f]{64}$'),source_revision integer NOT NULL CHECK(source_revision>0),
 disclosure_policy_revision integer NOT NULL CHECK(disclosure_policy_revision>0),mandatory_disclosures jsonb NOT NULL CHECK(jsonb_typeof(mandatory_disclosures)='array'),
 object_key text NOT NULL CHECK(length(object_key)>0),object_version text NOT NULL CHECK(length(object_version)>0),checksum_sha256 text NOT NULL CHECK(checksum_sha256~'^[0-9a-f]{64}$'),
 byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 52428800),content_type text NOT NULL CHECK(content_type='video/mp4'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),released_at timestamptz,
 PRIMARY KEY(workspace_id,placement_id,placement_revision,media_id),
 FOREIGN KEY(workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id),
 FOREIGN KEY(workspace_id,media_id) REFERENCES creative_media(workspace_id,id),
 FOREIGN KEY(workspace_id,creative_version_id) REFERENCES creative_variants(workspace_id,id),
 FOREIGN KEY(workspace_id,derived_approval_id) REFERENCES creative_instagram_copy_approvals(workspace_id,id),
 FOREIGN KEY(workspace_id,technical_receipt_id) REFERENCES creative_instagram_technical_receipts(workspace_id,id),
 CHECK(released_at IS NULL OR released_at>=created_at)
);
CREATE INDEX creative_instagram_approval_material_idx ON creative_instagram_copy_approvals(workspace_id,creative_version_id,media_id,media_version);
CREATE INDEX creative_instagram_approval_preparation_idx ON creative_instagram_copy_approvals(workspace_id,preparation_id);
CREATE INDEX creative_instagram_approval_technical_idx ON creative_instagram_copy_approvals(workspace_id,technical_receipt_id);
CREATE INDEX creative_instagram_approval_annotation_idx ON creative_instagram_copy_approvals(workspace_id,creative_version_id,annotation_revision_id);
CREATE INDEX creative_instagram_approval_actor_idx ON creative_instagram_copy_approvals(actor_user_id);
CREATE INDEX creative_instagram_approval_audit_idx ON creative_instagram_copy_approvals(audit_event_id);
CREATE INDEX creative_instagram_retention_active_media_idx ON creative_instagram_copy_retentions(workspace_id,media_id) WHERE released_at IS NULL;
CREATE INDEX creative_instagram_retention_approval_idx ON creative_instagram_copy_retentions(workspace_id,derived_approval_id);
CREATE INDEX creative_instagram_retention_technical_idx ON creative_instagram_copy_retentions(workspace_id,technical_receipt_id);
CREATE INDEX creative_instagram_retention_variant_idx ON creative_instagram_copy_retentions(workspace_id,creative_version_id);
CREATE INDEX creative_instagram_parent_variant_idx ON creative_instagram_copy_preparations(workspace_id,parent_creative_version_id);
CREATE INDEX creative_instagram_parent_job_idx ON creative_instagram_copy_preparations(workspace_id,parent_source_job_id);
CREATE INDEX creative_instagram_parent_quote_idx ON creative_instagram_copy_preparations(workspace_id,parent_quote_id);
CREATE INDEX creative_instagram_parent_annotation_idx ON creative_instagram_copy_preparations(workspace_id,parent_annotation_revision_id);
CREATE FUNCTION creative_instagram_copy_material(wid uuid,mid uuid,vid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('protocol','creative_instagram_derived_material_v1','preparationId',p.id::text,
 'technicalReceiptId',t.id::text,'technicalDigest',t.technical_digest,'parentProvenanceDigest',p.parent_provenance_digest,
 'mediaId',m.id::text,'mediaVersion',m.version,'objectVersionDigest',t.object_version_digest,'checksumSha256',m.checksum_sha256,'byteSize',m.byte_size,
 'width',m.width,'height',m.height,'durationMs',m.duration_ms,'creativeVersionId',v.id::text,'variantVersion',v.version,'creativeId',c.id::text,
 'annotationRevisionId',a.id::text,'annotationRevision',a.revision,'annotationHeadVersion',h.version,'captionSha256',encode(digest(a.caption,'sha256'),'hex'),
 'mandatoryDisclosures',p.parent_provenance->'mandatoryDisclosures','disclosurePolicyRevision',p.parent_provenance->'disclosurePolicyRevision')
 FROM creative_instagram_copy_preparations p JOIN creative_instagram_technical_receipts t ON t.workspace_id=p.workspace_id AND t.preparation_id=p.id
 JOIN creative_media m ON m.workspace_id=t.workspace_id AND m.id=t.media_id AND m.version=t.media_version
 JOIN creative_variants v ON v.workspace_id=p.workspace_id AND v.id=p.parent_creative_version_id
 JOIN creative_creatives c ON c.workspace_id=v.workspace_id AND c.id=v.creative_id
 JOIN creative_annotation_heads h ON h.workspace_id=v.workspace_id AND h.variant_id=v.id
 JOIN creative_annotation_revisions a ON a.workspace_id=h.workspace_id AND a.variant_id=h.variant_id AND a.id=h.revision_id
 WHERE p.workspace_id=wid AND t.media_id=mid AND v.id=vid AND p.state='ready' AND p.source_kind='generated'
 AND m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed' AND m.mime='video/mp4' AND m.source_job_id IS NULL
 AND m.checksum_sha256=t.checksum_sha256 AND m.byte_size=t.byte_size AND encode(digest(m.storage_version,'sha256'),'hex')=t.object_version_digest
 AND t.technical_digest=encode(digest(t.technical_facts::text,'sha256'),'hex') AND creative_instagram_facts_valid(t.technical_facts,t.source_checksum_sha256,t.checksum_sha256,t.byte_size)
 AND v.lifecycle<>'archived' AND c.archived_at IS NULL AND creative_instagram_parent_valid(p)
$$;
CREATE FUNCTION creative_instagram_derived_approval_digest(a creative_instagram_copy_approvals) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT encode(digest(jsonb_build_object('protocol',a.protocol,'workspaceId',a.workspace_id::text,'preparationId',a.preparation_id::text,
 'mediaId',a.media_id::text,'mediaVersion',a.media_version,'technicalReceiptId',a.technical_receipt_id::text,'technicalDigest',a.technical_digest,
 'parentProvenanceDigest',a.parent_provenance_digest,'creativeVersionId',a.creative_version_id::text,'variantVersion',a.variant_version,
 'annotationRevisionId',a.annotation_revision_id::text,'annotationRevision',a.annotation_revision,'annotationHeadVersion',a.annotation_head_version,
 'actorUserId',a.actor_user_id::text,'actorSessionHash',a.actor_session_hash,'sessionKeyId',a.session_key_id,'requestKey',a.request_key::text,
 'requestDigest',a.request_digest,'sourceVersion',a.source_version,'disclosurePolicyRevision',a.disclosure_policy_revision,'mandatoryDisclosures',a.mandatory_disclosures)::text,'sha256'),'hex')
$$;
CREATE FUNCTION creative_instagram_derived_approval_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE material jsonb; expected_digest text;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Instagram derived approval is immutable' USING ERRCODE='23514'; END IF;
 material:=creative_instagram_copy_material(NEW.workspace_id,NEW.media_id,NEW.creative_version_id);
 IF material IS NULL OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=NEW.workspace_id AND user_id=NEW.actor_user_id)
 OR NEW.source_version IS DISTINCT FROM encode(digest(material::text,'sha256'),'hex')
 OR (NEW.preparation_id::text,NEW.media_version,NEW.technical_receipt_id::text,NEW.technical_digest,NEW.parent_provenance_digest,NEW.variant_version,NEW.annotation_revision_id::text,NEW.annotation_revision,NEW.annotation_head_version,NEW.disclosure_policy_revision,NEW.mandatory_disclosures)
 IS DISTINCT FROM(material->>'preparationId',(material->>'mediaVersion')::integer,material->>'technicalReceiptId',material->>'technicalDigest',material->>'parentProvenanceDigest',(material->>'variantVersion')::integer,material->>'annotationRevisionId',(material->>'annotationRevision')::integer,(material->>'annotationHeadVersion')::integer,(material->>'disclosurePolicyRevision')::integer,material->'mandatoryDisclosures')
 OR NOT EXISTS(SELECT 1 FROM identity_audit_events e WHERE e.id=NEW.audit_event_id AND e.workspace_id=NEW.workspace_id AND e.actor_user_id=NEW.actor_user_id AND e.actor_kind='user' AND e.action='creative.media.instagram_copy.approved' AND e.target_type='media' AND e.target_id=NEW.media_id::text)
 OR NEW.created_at>clock_timestamp()
 THEN RAISE EXCEPTION 'Instagram derived approval differs from genuine current material' USING ERRCODE='23514'; END IF;
 expected_digest:=creative_instagram_derived_approval_digest(NEW);
 IF NEW.approval_digest IS NOT NULL AND NEW.approval_digest IS DISTINCT FROM expected_digest THEN RAISE EXCEPTION 'Instagram derived approval digest differs' USING ERRCODE='23514'; END IF;
 NEW.approval_digest:=expected_digest;NEW.creation_transaction_id:=txid_current();
 RETURN NEW;
END $$;
CREATE TRIGGER creative_instagram_derived_approval_guard BEFORE INSERT OR UPDATE OR DELETE ON creative_instagram_copy_approvals FOR EACH ROW EXECUTE FUNCTION creative_instagram_derived_approval_guard();
CREATE TRIGGER creative_instagram_derived_approval_truncate_guard BEFORE TRUNCATE ON creative_instagram_copy_approvals FOR EACH STATEMENT EXECUTE FUNCTION creative_instagram_derived_approval_guard();
CREATE FUNCTION creative_instagram_retention_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a creative_instagram_copy_approvals%ROWTYPE; s publishing_placement_snapshots%ROWTYPE; m creative_media%ROWTYPE;
BEGIN
 IF TG_OP IN('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'Instagram retention is retained' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
  IF (to_jsonb(NEW)-'released_at') IS DISTINCT FROM(to_jsonb(OLD)-'released_at') OR OLD.released_at IS NOT NULL OR NEW.released_at IS NULL OR NEW.released_at>clock_timestamp()
  OR NOT EXISTS(SELECT 1 FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_outcomes x ON x.workspace_id=o.workspace_id AND x.operation_id=o.id AND x.id=o.final_outcome_id JOIN billing_pilot_reservations r ON r.workspace_id=o.workspace_id AND r.id=o.reservation_id WHERE o.workspace_id=OLD.workspace_id AND o.placement_id=OLD.placement_id AND o.placement_revision=OLD.placement_revision AND o.protocol='pilot_publishing_post_v3' AND o.provider='instagram' AND o.snapshot_digest=OLD.snapshot_digest AND o.grant_id=r.grant_id AND o.intent_hash=r.intent_hash AND ((x.kind='nonsubmitted' AND r.state='released') OR (x.kind IN('cancelled','unsent') AND x.phase_id IS NULL AND r.state='released' AND ((x.kind='cancelled' AND x.reason='cancelled_before_content') OR (x.kind='unsent' AND x.reason IN('authority_revoked','grant_revoked','schedule_overdue'))) AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases cp WHERE cp.workspace_id=o.workspace_id AND cp.operation_id=o.id AND cp.kind IN('initialize','publish'))) OR (x.kind='public' AND o.state='published' AND r.state='captured')))
  THEN RAISE EXCEPTION 'Instagram release lacks exact original terminal proof' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO a FROM creative_instagram_copy_approvals WHERE workspace_id=NEW.workspace_id AND id=NEW.derived_approval_id;
 SELECT * INTO s FROM publishing_placement_snapshots WHERE workspace_id=NEW.workspace_id AND placement_id=NEW.placement_id AND revision=NEW.placement_revision;
 SELECT * INTO m FROM creative_media WHERE workspace_id=NEW.workspace_id AND id=NEW.media_id;
 IF a.id IS NULL OR s.placement_id IS NULL OR m.id IS NULL OR NEW.released_at IS NOT NULL OR NEW.created_at>clock_timestamp()
 OR a.source_version IS DISTINCT FROM encode(digest(creative_instagram_copy_material(a.workspace_id,a.media_id,a.creative_version_id)::text,'sha256'),'hex')
 OR a.approval_digest IS DISTINCT FROM creative_instagram_derived_approval_digest(a)
 OR NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=a.workspace_id AND user_id=a.actor_user_id)
 OR (NEW.media_id,NEW.media_version,NEW.creative_version_id,NEW.technical_receipt_id,NEW.technical_digest,NEW.source_revision,NEW.disclosure_policy_revision,NEW.mandatory_disclosures)
 IS DISTINCT FROM(a.media_id,a.media_version,a.creative_version_id,a.technical_receipt_id,a.technical_digest,a.annotation_revision,a.disclosure_policy_revision,a.mandatory_disclosures)
 OR (NEW.media_id,NEW.media_version::text,NEW.creative_version_id,NEW.snapshot_digest,NEW.checksum_sha256,NEW.byte_size,NEW.object_version,NEW.derived_approval_id,NEW.source_revision,NEW.disclosure_policy_revision,NEW.mandatory_disclosures)
 IS DISTINCT FROM(s.media_id,s.asset_version,s.creative_version_id,s.snapshot_digest,s.media_sha256,s.media_bytes,s.immutable_object_version,s.execution_approval_id,s.source_revision,s.disclosure_policy_revision,s.disclosures)
 OR s.mode<>'instagram_reels' OR s.provenance_source_id IS DISTINCT FROM a.preparation_id OR s.provenance_approval_digest IS DISTINCT FROM a.approval_digest
 OR (s.provider_options->>'_slowlane_instagram_technical_v1')::jsonb IS DISTINCT FROM jsonb_build_object('receiptId',a.technical_receipt_id::text,'technicalDigest',a.technical_digest,'policy','creative-instagram-h264-copy-v1','distributionProtocol','creative_instagram_derived_v1','approvalId',a.id::text)
 OR (NEW.object_key,NEW.object_version,NEW.checksum_sha256,NEW.byte_size,NEW.media_version) IS DISTINCT FROM(m.object_key,m.storage_version,m.checksum_sha256,m.byte_size,m.version)
 OR m.status<>'ready' OR m.upload_state<>'complete' OR m.quota_state<>'committed'
 OR NOT EXISTS(SELECT 1 FROM publishing_placements p JOIN publishing_reviews r ON r.workspace_id=p.workspace_id AND r.placement_id=p.id AND r.revision=p.current_revision WHERE p.workspace_id=NEW.workspace_id AND p.id=NEW.placement_id AND p.current_revision=NEW.placement_revision AND p.approved_digest=NEW.snapshot_digest AND r.approved_digest=NEW.snapshot_digest AND NOT p.automation_requested)
 THEN RAISE EXCEPTION 'Instagram retention differs from actual derived approval and Publishing snapshot' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER creative_instagram_retention_guard BEFORE INSERT OR UPDATE OR DELETE ON creative_instagram_copy_retentions FOR EACH ROW EXECUTE FUNCTION creative_instagram_retention_guard();
CREATE TRIGGER creative_instagram_retention_truncate_guard BEFORE TRUNCATE ON creative_instagram_copy_retentions FOR EACH STATEMENT EXECUTE FUNCTION creative_instagram_retention_guard();
CREATE FUNCTION creative_instagram_retained_media_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status IN('archived','rejected') AND NEW.status='ready' AND NEW.version<=OLD.version AND EXISTS(SELECT 1 FROM creative_instagram_technical_receipts WHERE workspace_id=OLD.workspace_id AND media_id=OLD.id) THEN RAISE EXCEPTION 'Revoked Instagram copy needs a new media version and evidence' USING ERRCODE='23514'; END IF;
 IF TG_OP='TRUNCATE' THEN IF EXISTS(SELECT 1 FROM creative_instagram_copy_retentions WHERE released_at IS NULL) THEN RAISE EXCEPTION 'Instagram retained media cannot be truncated' USING ERRCODE='23514'; END IF;RETURN NULL;END IF;
 IF EXISTS(SELECT 1 FROM creative_instagram_copy_retentions WHERE workspace_id=OLD.workspace_id AND media_id=OLD.id AND released_at IS NULL) THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Instagram retained media cannot be deleted' USING ERRCODE='23514'; END IF;
  IF (NEW.object_key,NEW.storage_version,NEW.checksum_sha256,NEW.byte_size,NEW.version) IS DISTINCT FROM(OLD.object_key,OLD.storage_version,OLD.checksum_sha256,OLD.byte_size,OLD.version)
   OR NEW.status='rejected' OR NEW.upload_state='cleanup_pending' OR NEW.quota_state IN('release_pending','deleted','released')
   THEN RAISE EXCEPTION 'Instagram retained object cannot enter physical cleanup' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER creative_instagram_retained_media_guard BEFORE UPDATE OR DELETE ON creative_media FOR EACH ROW EXECUTE FUNCTION creative_instagram_retained_media_guard();
CREATE TRIGGER creative_instagram_retained_media_truncate_guard BEFORE TRUNCATE ON creative_media FOR EACH STATEMENT EXECUTE FUNCTION creative_instagram_retained_media_guard();
CREATE FUNCTION creative_instagram_retained_creative_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL AND EXISTS(SELECT 1 FROM creative_instagram_copy_retentions t JOIN creative_variants v ON v.workspace_id=t.workspace_id AND v.id=t.creative_version_id WHERE t.workspace_id=OLD.workspace_id AND v.creative_id=OLD.id AND t.released_at IS NULL) THEN RAISE EXCEPTION 'Instagram retained creative cannot be archived' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER creative_instagram_retained_creative_guard BEFORE UPDATE ON creative_creatives FOR EACH ROW EXECUTE FUNCTION creative_instagram_retained_creative_guard();

--> statement-breakpoint
-- EXTERNAL UNREGISTERED candidate: Publishing Instagram V3 additive declarations.
-- Canonical25 remains unchanged; not a registered migration or activated provider contract.

--> statement-breakpoint
CREATE FUNCTION publishing_instagram_string_set(v text[],maximum_count integer,maximum_length integer) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT (array_ndims(v)=1 AND array_lower(v,1)=1 AND cardinality(v) BETWEEN 1 AND maximum_count AND array_position(v,NULL) IS NULL AND cardinality(v)=(SELECT count(DISTINCT item) FROM unnest(v) item) AND NOT EXISTS(SELECT 1 FROM unnest(v) item WHERE octet_length(item) NOT BETWEEN 1 AND maximum_length OR item ~ '[[:cntrl:]]')) IS TRUE
$$;
--> statement-breakpoint
CREATE TABLE publishing_instagram_review_requests (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  request_key uuid NOT NULL,
  protocol text NOT NULL,
  actor_user_id uuid NOT NULL,
  actor_session_hash text NOT NULL,
  session_key_id text NOT NULL,
  command_digest text NOT NULL,
  scheduling_intent_digest text NOT NULL,
  kind text NOT NULL,
  placement_id uuid,
  expected_placement_revision integer,
  account_id uuid NOT NULL,
  account_revision bigint NOT NULL,
  account_source_version text NOT NULL,
  credential_id uuid NOT NULL,
  credential_revision bigint NOT NULL,
  credential_fingerprint text NOT NULL,
  app_id text NOT NULL,
  graph_version text NOT NULL,
  product text NOT NULL,
  facebook_user_id text NOT NULL,
  page_id text NOT NULL,
  professional_subject text NOT NULL,
  campaign_id uuid NOT NULL,
  campaign_version integer NOT NULL,
  campaign_brief_id uuid NOT NULL,
  material_digest text NOT NULL,
  approved_hashtag text NOT NULL,
  required_disclosures text[] NOT NULL,
  use_manifest_hash text NOT NULL,
  contract_revision text NOT NULL,
  started_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  max_gets integer NOT NULL,
  execution_state text NOT NULL DEFAULT 'prepared',
  dispatch_generation integer NOT NULL,
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  audit_id uuid NOT NULL,
  request_hash text NOT NULL,
  operator_use_manifest jsonb NOT NULL,
  material_canonical text NOT NULL,
  media_id uuid NOT NULL,
  media_version integer NOT NULL,
  media_object_version_digest text NOT NULL,
  media_checksum_sha256 text NOT NULL,
  media_bytes bigint NOT NULL,
  technical_receipt_id uuid NOT NULL,
  technical_digest text NOT NULL,
  derived_approval_id uuid NOT NULL,
  creative_version_id uuid NOT NULL,
  source_revision integer NOT NULL,
  CONSTRAINT publishing_instagram_review_requests_pk PRIMARY KEY(id),
  CONSTRAINT publishing_instagram_review_requests_tenant_uq UNIQUE(workspace_id,id),
  CONSTRAINT publishing_instagram_review_requests_identity_uq UNIQUE(workspace_id,request_key),
  CONSTRAINT publishing_instagram_review_requests_bounds_ck CHECK (((actor_session_hash ~ '^[a-f0-9]{64}$') AND (session_key_id ~ '^[A-Za-z0-9._-]{1,64}$') AND (command_digest ~ '^[a-f0-9]{64}$') AND (scheduling_intent_digest ~ '^[a-f0-9]{64}$') AND ((expected_placement_revision IS NULL OR expected_placement_revision>0)) AND (account_revision BETWEEN 1 AND 9000000000000000) AND (account_source_version ~ '^[a-f0-9]{64}$') AND (octet_length(account_source_version) BETWEEN 1 AND 120) AND (credential_revision BETWEEN 1 AND 9000000000000000) AND (credential_fingerprint ~ '^[a-f0-9]{64}$') AND (app_id ~ '^[1-9][0-9]{0,63}$') AND (graph_version='v27.0') AND (product='instagram_facebook_login_page_linked') AND (facebook_user_id ~ '^[1-9][0-9]{0,63}$') AND (page_id ~ '^[1-9][0-9]{0,63}$') AND (professional_subject ~ '^[1-9][0-9]{0,63}$') AND (campaign_version>0) AND (material_digest ~ '^[a-f0-9]{64}$') AND (approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$') AND (required_disclosures=ARRAY['synthetic_media']::text[]) AND (use_manifest_hash ~ '^[a-f0-9]{64}$') AND (contract_revision ~ '^[a-f0-9]{64}$') AND (request_hash ~ '^[a-f0-9]{64}$') AND (media_version>0) AND (media_object_version_digest ~ '^[a-f0-9]{64}$') AND (media_checksum_sha256 ~ '^[a-f0-9]{64}$') AND (media_bytes BETWEEN 1 AND 9000000000000000) AND (technical_digest ~ '^[a-f0-9]{64}$') AND (source_revision>0) AND (protocol='instagram_review_request_v1') AND (((kind='create' AND placement_id IS NULL AND expected_placement_revision IS NULL) OR (kind='reschedule' AND placement_id IS NOT NULL AND expected_placement_revision IS NOT NULL))) AND (deadline_at>started_at AND deadline_at<=started_at+interval '10 seconds') AND (max_gets=7) AND (dispatch_generation=1) AND (execution_state IN ('prepared','complete','abandoned')) AND (octet_length(operator_use_manifest::text)<=8192) AND (octet_length(material_canonical) BETWEEN 2 AND 32768) AND (material_digest=encode(digest(convert_to(material_canonical,'UTF8'),'sha256'),'hex'))) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE publishing_instagram_review_receipts (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL,
  protocol text NOT NULL,
  actor_user_id uuid NOT NULL,
  actor_session_hash text NOT NULL,
  session_key_id text NOT NULL,
  account_id uuid NOT NULL,
  account_revision bigint NOT NULL,
  account_source_version text NOT NULL,
  credential_id uuid NOT NULL,
  credential_revision bigint NOT NULL,
  credential_fingerprint text NOT NULL,
  app_id text NOT NULL,
  graph_version text NOT NULL,
  facebook_user_id text NOT NULL,
  page_id text NOT NULL,
  professional_subject text NOT NULL,
  page_tasks text[] NOT NULL,
  granted_scopes text[] NOT NULL,
  user_expires_at timestamptz NOT NULL,
  campaign_id uuid NOT NULL,
  campaign_version integer NOT NULL,
  campaign_brief_id uuid NOT NULL,
  material_digest text NOT NULL,
  approved_hashtag text NOT NULL,
  hashtag_id text NOT NULL,
  required_disclosures text[] NOT NULL,
  tag_attempt_id uuid NOT NULL,
  resolution_id uuid NOT NULL,
  access_probe_hash text NOT NULL,
  use_manifest_hash text NOT NULL,
  contract_revision text NOT NULL,
  observed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  audit_id uuid NOT NULL,
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  result_hash text NOT NULL,
  technical_receipt_id uuid NOT NULL,
  technical_digest text NOT NULL,
  derived_approval_id uuid NOT NULL,
  quota_usage bigint NOT NULL,
  quota_total bigint NOT NULL,
  quota_duration integer NOT NULL,
  quota_observed_at timestamptz NOT NULL,
  CONSTRAINT publishing_instagram_review_receipts_pk PRIMARY KEY(id),
  CONSTRAINT publishing_instagram_review_receipts_tenant_uq UNIQUE(workspace_id,id),
  CONSTRAINT publishing_instagram_review_receipts_identity_uq UNIQUE(workspace_id,request_id),
  CONSTRAINT publishing_instagram_review_receipts_bounds_ck CHECK (((actor_session_hash ~ '^[a-f0-9]{64}$') AND (session_key_id ~ '^[A-Za-z0-9._-]{1,64}$') AND (account_revision BETWEEN 1 AND 9000000000000000) AND (octet_length(account_source_version) BETWEEN 1 AND 120) AND (credential_revision BETWEEN 1 AND 9000000000000000) AND (credential_fingerprint ~ '^[a-f0-9]{64}$') AND (app_id ~ '^[1-9][0-9]{0,63}$') AND (graph_version='v27.0') AND (facebook_user_id ~ '^[1-9][0-9]{0,63}$') AND (page_id ~ '^[1-9][0-9]{0,63}$') AND (professional_subject ~ '^[1-9][0-9]{0,63}$') AND (campaign_version>0) AND (material_digest ~ '^[a-f0-9]{64}$') AND (approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$') AND (hashtag_id ~ '^[1-9][0-9]{0,63}$') AND (required_disclosures=ARRAY['synthetic_media']::text[]) AND (access_probe_hash ~ '^[a-f0-9]{64}$') AND (use_manifest_hash ~ '^[a-f0-9]{64}$') AND (contract_revision ~ '^[a-f0-9]{64}$') AND (result_hash ~ '^[a-f0-9]{64}$') AND (technical_digest ~ '^[a-f0-9]{64}$') AND (quota_total BETWEEN 1 AND 9000000000000000) AND (protocol='instagram_reels_review_v1') AND (expires_at=observed_at+interval '5 minutes') AND (user_expires_at>observed_at) AND (quota_usage BETWEEN 0 AND 9000000000000000) AND (quota_usage<quota_total) AND (quota_duration=86400) AND (quota_observed_at<=observed_at) AND (publishing_instagram_string_set(page_tasks,64,64) AND page_tasks && ARRAY['MANAGE','CREATE_CONTENT']::text[]) AND (publishing_instagram_string_set(granted_scopes,64,256) AND granted_scopes @> ARRAY['instagram_basic','instagram_content_publish','pages_show_list','pages_read_engagement']::text[] AND granted_scopes && ARRAY['ads_read','ads_management']::text[])) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE publishing_instagram_hashtag_buckets (
  id uuid NOT NULL,
  product text NOT NULL,
  app_id text NOT NULL,
  professional_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  version bigint NOT NULL DEFAULT 0,
  last_mutation_transaction_id bigint,
  CONSTRAINT publishing_instagram_hashtag_buckets_pk PRIMARY KEY(id),
  CONSTRAINT publishing_instagram_hashtag_buckets_identity_uq UNIQUE(product,professional_subject),
  CONSTRAINT publishing_instagram_hashtag_buckets_bounds_ck CHECK (((product='instagram_facebook_login_page_linked') AND (app_id ~ '^[1-9][0-9]{0,63}$') AND (professional_subject ~ '^[1-9][0-9]{0,63}$') AND (version BETWEEN 0 AND 9000000000000000) AND (((version=0 AND last_mutation_transaction_id IS NULL) OR (version>0 AND last_mutation_transaction_id IS NOT NULL)))) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE publishing_instagram_hashtag_attempts (
  id uuid NOT NULL,
  bucket_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  origin_kind text NOT NULL,
  review_request_id uuid,
  operation_id uuid,
  phase_id uuid,
  job_fence bigint,
  approved_hashtag text NOT NULL,
  unresolved_query_hash text NOT NULL,
  known_hashtag_id text,
  request_digest text NOT NULL,
  credential_fingerprint text NOT NULL,
  use_manifest_hash text NOT NULL,
  prepared_at timestamptz NOT NULL,
  original_deadline_at timestamptz NOT NULL,
  count_until timestamptz NOT NULL,
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  audit_id uuid NOT NULL,
  intent_hash text NOT NULL,
  window_id uuid NOT NULL,
  CONSTRAINT publishing_instagram_hashtag_attempts_pk PRIMARY KEY(id),
  CONSTRAINT publishing_instagram_hashtag_attempts_bucket_id_uq UNIQUE(bucket_id,id),
  CONSTRAINT publishing_instagram_hashtag_attempts_tenant_uq UNIQUE(workspace_id,id),
  CONSTRAINT publishing_instagram_hashtag_attempts_bounds_ck CHECK ((((job_fence IS NULL OR job_fence>0)) AND (approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$') AND (unresolved_query_hash ~ '^[a-f0-9]{64}$') AND ((known_hashtag_id IS NULL OR known_hashtag_id ~ '^[1-9][0-9]{0,63}$')) AND (request_digest ~ '^[a-f0-9]{64}$') AND (credential_fingerprint ~ '^[a-f0-9]{64}$') AND (use_manifest_hash ~ '^[a-f0-9]{64}$') AND (intent_hash ~ '^[a-f0-9]{64}$') AND (((origin_kind='review' AND review_request_id IS NOT NULL AND operation_id IS NULL AND phase_id IS NULL AND job_fence IS NULL) OR (origin_kind='phase' AND review_request_id IS NULL AND operation_id IS NOT NULL AND phase_id IS NOT NULL AND job_fence IS NOT NULL))) AND (original_deadline_at>prepared_at AND original_deadline_at<=prepared_at+interval '25 seconds') AND (count_until>prepared_at AND count_until<=original_deadline_at+interval '168 hours') AND (unresolved_query_hash=encode(digest(convert_to(approved_hashtag,'UTF8'),'sha256'),'hex'))) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE publishing_instagram_hashtag_resolutions (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  protocol text NOT NULL,
  approved_hashtag text NOT NULL,
  hashtag_id text NOT NULL,
  app_id text NOT NULL,
  professional_subject text NOT NULL,
  graph_version text NOT NULL,
  observed_at timestamptz NOT NULL,
  audit_id uuid NOT NULL,
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  result_hash text NOT NULL,
  bucket_id uuid NOT NULL,
  canonical_window_id uuid NOT NULL,
  CONSTRAINT publishing_instagram_hashtag_resolutions_pk PRIMARY KEY(id),
  CONSTRAINT publishing_instagram_hashtag_resolutions_tenant_uq UNIQUE(workspace_id,id),
  CONSTRAINT publishing_instagram_hashtag_resolutions_identity_uq UNIQUE(workspace_id,attempt_id),
  CONSTRAINT publishing_instagram_hashtag_resolutions_bounds_ck CHECK (((approved_hashtag ~ '^#[A-Za-z0-9_]{1,100}$') AND (hashtag_id ~ '^[1-9][0-9]{0,63}$') AND (app_id ~ '^[1-9][0-9]{0,63}$') AND (professional_subject ~ '^[1-9][0-9]{0,63}$') AND (graph_version='v27.0') AND (result_hash ~ '^[a-f0-9]{64}$') AND (protocol='instagram_hashtag_resolution_v1')) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE publishing_instagram_public_receipts (
  id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  phase_id uuid NOT NULL,
  job_fence bigint NOT NULL,
  protocol text NOT NULL,
  request_digest text NOT NULL,
  review_receipt_id uuid NOT NULL,
  tag_attempt_id uuid NOT NULL,
  hashtag_resolution_id uuid NOT NULL,
  original_container_id text NOT NULL,
  original_media_id text NOT NULL,
  original_owner_id text NOT NULL,
  app_id text NOT NULL,
  graph_version text NOT NULL,
  hashtag_id text NOT NULL,
  media_type text NOT NULL,
  media_product_type text NOT NULL,
  required_disclosures text[] NOT NULL,
  is_ai_generated boolean NOT NULL,
  source_edge text NOT NULL,
  matched_media_id text NOT NULL,
  page_ordinal integer NOT NULL,
  identity_fact_hash text NOT NULL,
  original_public_fact_hash text NOT NULL,
  credential_fingerprint text NOT NULL,
  use_manifest_hash text NOT NULL,
  contract_revision text NOT NULL,
  observed_at timestamptz NOT NULL,
  audit_id uuid NOT NULL,
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  result_hash text NOT NULL,
  CONSTRAINT publishing_instagram_public_receipts_pk PRIMARY KEY(id),
  CONSTRAINT publishing_instagram_public_receipts_tenant_uq UNIQUE(workspace_id,id),
  CONSTRAINT publishing_instagram_public_receipts_identity_uq UNIQUE(workspace_id,phase_id),
  CONSTRAINT publishing_instagram_public_receipts_bounds_ck CHECK (((job_fence>0) AND (request_digest ~ '^[a-f0-9]{64}$') AND (original_container_id ~ '^[1-9][0-9]{0,63}$') AND (original_media_id ~ '^[1-9][0-9]{0,63}$') AND (original_owner_id ~ '^[1-9][0-9]{0,63}$') AND (app_id ~ '^[1-9][0-9]{0,63}$') AND (graph_version='v27.0') AND (hashtag_id ~ '^[1-9][0-9]{0,63}$') AND (required_disclosures=ARRAY['synthetic_media']::text[]) AND (matched_media_id ~ '^[1-9][0-9]{0,63}$') AND (identity_fact_hash ~ '^[a-f0-9]{64}$') AND (original_public_fact_hash ~ '^[a-f0-9]{64}$') AND (credential_fingerprint ~ '^[a-f0-9]{64}$') AND (use_manifest_hash ~ '^[a-f0-9]{64}$') AND (contract_revision ~ '^[a-f0-9]{64}$') AND (result_hash ~ '^[a-f0-9]{64}$') AND (protocol='instagram_original_top_media_public_v1') AND (media_type='VIDEO') AND (media_product_type='REELS') AND (is_ai_generated IS TRUE) AND (source_edge='ig_hashtag.top_media') AND (matched_media_id=original_media_id) AND (page_ordinal BETWEEN 1 AND 3)) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE publishing_instagram_deployment_pins (
  product text NOT NULL,
  app_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT publishing_instagram_deployment_pins_pk PRIMARY KEY(product),
  CONSTRAINT publishing_instagram_deployment_pins_bounds_ck CHECK (((product='instagram_facebook_login_page_linked') AND (app_id ~ '^[1-9][0-9]{0,63}$')) IS TRUE)
);
--> statement-breakpoint
CREATE TABLE publishing_instagram_hashtag_windows (
  id uuid NOT NULL,
  bucket_id uuid NOT NULL,
  key_kind text NOT NULL,
  key_value text NOT NULL,
  generation bigint NOT NULL,
  first_attempt_id uuid NOT NULL,
  anchor_deadline_at timestamptz NOT NULL,
  count_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_transaction_id bigint NOT NULL DEFAULT txid_current(),
  CONSTRAINT publishing_instagram_hashtag_windows_pk PRIMARY KEY(id),
  CONSTRAINT publishing_instagram_hashtag_windows_bucket_id_uq UNIQUE(bucket_id,id),
  CONSTRAINT publishing_instagram_hashtag_windows_identity_uq UNIQUE(bucket_id,key_kind,key_value,generation),
  CONSTRAINT publishing_instagram_hashtag_windows_bounds_ck CHECK (((generation BETWEEN 1 AND 9000000000000000) AND (((key_kind='query' AND key_value ~ '^[a-f0-9]{64}$') OR (key_kind='id' AND key_value ~ '^[1-9][0-9]{0,63}$'))) AND (count_until=anchor_deadline_at+interval '168 hours')) IS TRUE)
);
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_actor_user_id_fk FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_audit_id_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_account_id_fk FOREIGN KEY(workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_credential_id_fk FOREIGN KEY(workspace_id,credential_id) REFERENCES publishing_credential_vault(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_technical_receipt_id_fk FOREIGN KEY(workspace_id,technical_receipt_id) REFERENCES creative_instagram_technical_receipts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_derived_approval_id_fk FOREIGN KEY(workspace_id,derived_approval_id) REFERENCES creative_instagram_copy_approvals(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_creative_version_id_fk FOREIGN KEY(workspace_id,creative_version_id) REFERENCES creative_variants(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_campaign_fk FOREIGN KEY(campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_brief_fk FOREIGN KEY(campaign_brief_id,workspace_id,campaign_id) REFERENCES planning_briefs(id,workspace_id,campaign_id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_requests ADD CONSTRAINT publishing_instagram_review_requests_placement_fk FOREIGN KEY(workspace_id,placement_id) REFERENCES publishing_placements(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_actor_user_id_fk FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_audit_id_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_account_id_fk FOREIGN KEY(workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_credential_id_fk FOREIGN KEY(workspace_id,credential_id) REFERENCES publishing_credential_vault(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_request_id_fk FOREIGN KEY(workspace_id,request_id) REFERENCES publishing_instagram_review_requests(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_tag_attempt_id_fk FOREIGN KEY(workspace_id,tag_attempt_id) REFERENCES publishing_instagram_hashtag_attempts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_resolution_id_fk FOREIGN KEY(workspace_id,resolution_id) REFERENCES publishing_instagram_hashtag_resolutions(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_technical_receipt_id_fk FOREIGN KEY(workspace_id,technical_receipt_id) REFERENCES creative_instagram_technical_receipts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_derived_approval_id_fk FOREIGN KEY(workspace_id,derived_approval_id) REFERENCES creative_instagram_copy_approvals(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_campaign_fk FOREIGN KEY(campaign_id,workspace_id) REFERENCES planning_campaigns(id,workspace_id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_review_receipts ADD CONSTRAINT publishing_instagram_review_receipts_brief_fk FOREIGN KEY(campaign_brief_id,workspace_id,campaign_id) REFERENCES planning_briefs(id,workspace_id,campaign_id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_attempts ADD CONSTRAINT publishing_instagram_hashtag_attempts_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_attempts ADD CONSTRAINT publishing_instagram_hashtag_attempts_audit_id_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_attempts ADD CONSTRAINT publishing_instagram_hashtag_attempts_review_request_id_fk FOREIGN KEY(workspace_id,review_request_id) REFERENCES publishing_instagram_review_requests(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_attempts ADD CONSTRAINT publishing_instagram_hashtag_attempts_operation_id_fk FOREIGN KEY(workspace_id,operation_id) REFERENCES publishing_pilot_post_operations(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_attempts ADD CONSTRAINT publishing_instagram_hashtag_attempts_phase_id_fk FOREIGN KEY(workspace_id,phase_id) REFERENCES publishing_pilot_post_phases(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_attempts ADD CONSTRAINT publishing_instagram_hashtag_attempts_bucket_fk FOREIGN KEY(bucket_id) REFERENCES publishing_instagram_hashtag_buckets(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_attempts ADD CONSTRAINT publishing_instagram_hashtag_attempts_window_fk FOREIGN KEY(bucket_id,window_id) REFERENCES publishing_instagram_hashtag_windows(bucket_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_resolutions ADD CONSTRAINT publishing_instagram_hashtag_resolutions_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_resolutions ADD CONSTRAINT publishing_instagram_hashtag_resolutions_audit_id_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_resolutions ADD CONSTRAINT publishing_instagram_hashtag_resolutions_attempt_id_fk FOREIGN KEY(workspace_id,attempt_id) REFERENCES publishing_instagram_hashtag_attempts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_resolutions ADD CONSTRAINT publishing_instagram_hashtag_resolutions_bucket_fk FOREIGN KEY(bucket_id) REFERENCES publishing_instagram_hashtag_buckets(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_resolutions ADD CONSTRAINT publishing_instagram_hashtag_resolutions_canonical_window_fk FOREIGN KEY(bucket_id,canonical_window_id) REFERENCES publishing_instagram_hashtag_windows(bucket_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_public_receipts ADD CONSTRAINT publishing_instagram_public_receipts_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_public_receipts ADD CONSTRAINT publishing_instagram_public_receipts_audit_id_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_public_receipts ADD CONSTRAINT publishing_instagram_public_receipts_tag_attempt_id_fk FOREIGN KEY(workspace_id,tag_attempt_id) REFERENCES publishing_instagram_hashtag_attempts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_public_receipts ADD CONSTRAINT publishing_instagram_public_receipts_hashtag_resolution_id_fk FOREIGN KEY(workspace_id,hashtag_resolution_id) REFERENCES publishing_instagram_hashtag_resolutions(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_public_receipts ADD CONSTRAINT publishing_instagram_public_receipts_review_receipt_id_fk FOREIGN KEY(workspace_id,review_receipt_id) REFERENCES publishing_instagram_review_receipts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_public_receipts ADD CONSTRAINT publishing_instagram_public_receipts_operation_id_fk FOREIGN KEY(workspace_id,operation_id) REFERENCES publishing_pilot_post_operations(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_public_receipts ADD CONSTRAINT publishing_instagram_public_receipts_phase_id_fk FOREIGN KEY(workspace_id,phase_id) REFERENCES publishing_pilot_post_phases(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_windows ADD CONSTRAINT publishing_instagram_hashtag_windows_first_attempt_fk FOREIGN KEY(bucket_id,first_attempt_id) REFERENCES publishing_instagram_hashtag_attempts(bucket_id,id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE publishing_instagram_hashtag_windows ADD CONSTRAINT publishing_instagram_hashtag_windows_bucket_fk FOREIGN KEY(bucket_id) REFERENCES publishing_instagram_hashtag_buckets(id) ON DELETE RESTRICT;
--> statement-breakpoint
CREATE INDEX publishing_instagram_review_request_account_idx ON publishing_instagram_review_requests(workspace_id,account_id,started_at,id);
--> statement-breakpoint
CREATE INDEX publishing_instagram_review_request_deadline_idx ON publishing_instagram_review_requests(deadline_at,id);
--> statement-breakpoint
CREATE INDEX publishing_instagram_review_receipt_account_idx ON publishing_instagram_review_receipts(workspace_id,account_id,observed_at,id);
--> statement-breakpoint
CREATE UNIQUE INDEX publishing_instagram_attempt_review_uq ON publishing_instagram_hashtag_attempts(review_request_id) WHERE origin_kind='review';
--> statement-breakpoint
CREATE UNIQUE INDEX publishing_instagram_attempt_phase_uq ON publishing_instagram_hashtag_attempts(workspace_id,phase_id) WHERE origin_kind='phase';
--> statement-breakpoint
CREATE INDEX publishing_instagram_attempt_active_idx ON publishing_instagram_hashtag_attempts(bucket_id,count_until,unresolved_query_hash);
--> statement-breakpoint
CREATE INDEX publishing_instagram_attempt_known_idx ON publishing_instagram_hashtag_attempts(bucket_id,known_hashtag_id,count_until) WHERE known_hashtag_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX publishing_instagram_resolution_subject_idx ON publishing_instagram_hashtag_resolutions(app_id,professional_subject,approved_hashtag,hashtag_id,observed_at);
--> statement-breakpoint
CREATE INDEX publishing_instagram_public_operation_idx ON publishing_instagram_public_receipts(workspace_id,operation_id,observed_at,id);
--> statement-breakpoint
CREATE INDEX publishing_instagram_window_active_idx ON publishing_instagram_hashtag_windows(bucket_id,count_until,key_kind,key_value);
--> statement-breakpoint
CREATE INDEX publishing_instagram_window_first_attempt_idx ON publishing_instagram_hashtag_windows(first_attempt_id);
--> statement-breakpoint
CREATE INDEX publishing_instagram_resolution_window_idx ON publishing_instagram_hashtag_resolutions(bucket_id,canonical_window_id);
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_review_request_hash(r publishing_instagram_review_requests) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET TimeZone='UTC' AS $$
 SELECT encode(digest(convert_to((jsonb_build_object('id',r.id,'workspace_id',r.workspace_id,'request_key',r.request_key,'protocol',r.protocol,'actor_user_id',r.actor_user_id,'actor_session_hash',r.actor_session_hash,'session_key_id',r.session_key_id,'command_digest',r.command_digest,'scheduling_intent_digest',r.scheduling_intent_digest,'kind',r.kind,'placement_id',r.placement_id,'expected_placement_revision',r.expected_placement_revision,'account_id',r.account_id,'account_revision',r.account_revision,'account_source_version',r.account_source_version,'credential_id',r.credential_id,'credential_revision',r.credential_revision,'credential_fingerprint',r.credential_fingerprint,'app_id',r.app_id,'graph_version',r.graph_version) || jsonb_build_object('product',r.product,'facebook_user_id',r.facebook_user_id,'page_id',r.page_id,'professional_subject',r.professional_subject,'campaign_id',r.campaign_id,'campaign_version',r.campaign_version,'campaign_brief_id',r.campaign_brief_id,'material_digest',r.material_digest,'approved_hashtag',r.approved_hashtag,'required_disclosures',r.required_disclosures,'use_manifest_hash',r.use_manifest_hash,'contract_revision',r.contract_revision,'started_at',r.started_at,'deadline_at',r.deadline_at,'max_gets',r.max_gets,'dispatch_generation',r.dispatch_generation,'created_transaction_id',r.created_transaction_id,'audit_id',r.audit_id,'operator_use_manifest',r.operator_use_manifest,'material_canonical',r.material_canonical) || jsonb_build_object('media_id',r.media_id,'media_version',r.media_version,'media_object_version_digest',r.media_object_version_digest,'media_checksum_sha256',r.media_checksum_sha256,'media_bytes',r.media_bytes,'technical_receipt_id',r.technical_receipt_id,'technical_digest',r.technical_digest,'derived_approval_id',r.derived_approval_id,'creative_version_id',r.creative_version_id,'source_revision',r.source_revision))::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_review_receipt_hash(r publishing_instagram_review_receipts) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET TimeZone='UTC' AS $$
 SELECT encode(digest(convert_to(((to_jsonb(r)-'result_hash'))::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_hashtag_attempt_hash(r publishing_instagram_hashtag_attempts) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET TimeZone='UTC' AS $$
 SELECT encode(digest(convert_to(((to_jsonb(r)-'intent_hash'))::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_hashtag_resolution_hash(r publishing_instagram_hashtag_resolutions) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET TimeZone='UTC' AS $$
 SELECT encode(digest(convert_to(((to_jsonb(r)-'result_hash'))::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_public_receipt_hash(r publishing_instagram_public_receipts) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET TimeZone='UTC' AS $$
 SELECT encode(digest(convert_to(((to_jsonb(r)-'result_hash'))::text,'UTF8'),'sha256'),'hex')
$$;

--> statement-breakpoint
-- External additive declarations only; prior canonical SQL bytes are untouched.
ALTER TABLE publishing_placement_snapshots ADD COLUMN instagram_review_id uuid;
--> statement-breakpoint
ALTER TABLE publishing_placement_snapshots ADD CONSTRAINT publishing_snapshot_instagram_review_fk FOREIGN KEY(workspace_id,instagram_review_id) REFERENCES publishing_instagram_review_receipts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_placement_snapshots ADD CONSTRAINT publishing_snapshot_instagram_kind_ck CHECK ((mode='instagram_reels' OR instagram_review_id IS NULL) IS TRUE);
--> statement-breakpoint
CREATE UNIQUE INDEX publishing_snapshot_instagram_review_uq ON publishing_placement_snapshots(workspace_id,instagram_review_id) WHERE instagram_review_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD COLUMN instagram_review_id uuid, ADD COLUMN instagram_container_outcome_id uuid, ADD COLUMN instagram_media_outcome_id uuid;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_instagram_review_fk FOREIGN KEY(workspace_id,instagram_review_id) REFERENCES publishing_instagram_review_receipts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_instagram_container_fk FOREIGN KEY(workspace_id,instagram_container_outcome_id) REFERENCES publishing_pilot_post_outcomes(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_instagram_media_fk FOREIGN KEY(workspace_id,instagram_media_outcome_id) REFERENCES publishing_pilot_post_outcomes(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_instagram_columns_ck CHECK (((protocol='pilot_publishing_post_v3' AND instagram_review_id IS NOT NULL) OR (protocol<>'pilot_publishing_post_v3' AND instagram_review_id IS NULL AND instagram_container_outcome_id IS NULL AND instagram_media_outcome_id IS NULL)) IS TRUE);
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases ADD COLUMN observed_account_revision bigint, ADD COLUMN observed_account_source_version text, ADD COLUMN observed_credential_revision bigint, ADD COLUMN observed_credential_fingerprint text, ADD COLUMN instagram_intent_stage text;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases ADD CONSTRAINT publishing_post_instagram_observation_ck CHECK (((protocol<>'pilot_publishing_post_v3' AND observed_account_revision IS NULL AND observed_account_source_version IS NULL AND observed_credential_revision IS NULL AND observed_credential_fingerprint IS NULL AND instagram_intent_stage IS NULL) OR (protocol='pilot_publishing_post_v3' AND ((kind='recover' AND observed_account_revision IS NULL AND observed_account_source_version IS NULL AND observed_credential_revision IS NULL AND observed_credential_fingerprint IS NULL) OR (kind<>'recover' AND observed_account_revision BETWEEN 1 AND 9000000000000000 AND octet_length(observed_account_source_version) BETWEEN 1 AND 120 AND observed_credential_revision BETWEEN 1 AND 9000000000000000 AND observed_credential_fingerprint ~ '^[a-f0-9]{64}$')) AND ((kind='preflight' AND instagram_intent_stage IN ('before_initialize','before_publish')) OR (kind<>'preflight' AND instagram_intent_stage IS NULL)))) IS TRUE);
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD COLUMN instagram_public_receipt_id uuid;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_instagram_public_fk FOREIGN KEY(workspace_id,instagram_public_receipt_id) REFERENCES publishing_instagram_public_receipts(workspace_id,id) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_instagram_public_kind_ck CHECK ((((protocol='pilot_publishing_post_v3' AND kind='public' AND instagram_public_receipt_id IS NOT NULL) OR ((protocol<>'pilot_publishing_post_v3' OR kind<>'public') AND instagram_public_receipt_id IS NULL))) IS TRUE);

--> statement-breakpoint
-- External candidate guards. SQL binds original persisted facts; private runtime
-- producer capabilities separately establish actual provider observation/use authority.
CREATE FUNCTION publishing_instagram_use_manifest_shape(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE k text;
BEGIN
 IF (jsonb_typeof(v)='object' AND (SELECT count(*)=12 FROM jsonb_object_keys(v)) AND v->>'protocol'='instagram_reviewed_use_v1' AND v->>'product'='instagram_facebook_login_page_linked' AND jsonb_typeof(v->'appId')='string' AND v->>'appId' ~ '^[1-9][0-9]{0,63}$' AND v->>'graphVersion'='v27.0' AND jsonb_typeof(v->'reviewedAt')='string' AND length(v->>'reviewedAt') BETWEEN 20 AND 64 AND v->>'reviewedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$') IS NOT TRUE THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['appReviewEvidenceSha256','businessVerificationEvidenceSha256','allowedDiscoveryUseEvidenceSha256','minimalAccountingRetentionEvidenceSha256','applicableAgreementsEvidenceSha256','licensingRetentionBackupPolicySha256','graphContractSha256'] LOOP
  IF (jsonb_typeof(v->k)='string' AND v->>k ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN RETURN false; END IF;
 END LOOP;
 PERFORM (v->>'reviewedAt')::timestamptz;
 RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_use_manifest_hash(v jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT encode(digest(convert_to(v::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Immutable original Instagram proof' USING ERRCODE='55000';
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_review_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual_now timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Permanent Instagram review identity' USING ERRCODE='55000'; END IF;
 IF TG_OP='UPDATE' THEN
  IF (to_jsonb(NEW)-'execution_state') IS DISTINCT FROM (to_jsonb(OLD)-'execution_state') OR OLD.execution_state<>'prepared' OR NEW.execution_state NOT IN ('complete','abandoned') OR OLD.request_hash IS DISTINCT FROM publishing_instagram_review_request_hash(OLD) THEN RAISE EXCEPTION 'Invalid Instagram review transition' USING ERRCODE='23514'; END IF;
  IF NEW.execution_state='complete' AND NOT EXISTS(
   SELECT 1 FROM publishing_instagram_review_receipts r JOIN publishing_placement_snapshots s ON s.workspace_id=r.workspace_id AND s.instagram_review_id=r.id JOIN publishing_commands c ON c.workspace_id=r.workspace_id AND c.command_key=OLD.request_key
   WHERE r.workspace_id=OLD.workspace_id AND r.request_id=OLD.id AND r.result_hash=publishing_instagram_review_receipt_hash(r) AND c.command_digest=OLD.scheduling_intent_digest
   AND s.review_author_user_id=OLD.actor_user_id AND s.account_id=OLD.account_id AND s.mode='instagram_reels' AND c.response->>'placementId'=s.placement_id::text AND c.response->'revision'=to_jsonb(s.revision) AND c.response->>'digest'=s.snapshot_digest
   AND ((OLD.kind='create' AND s.revision=1) OR (OLD.kind='reschedule' AND s.placement_id=OLD.placement_id AND s.revision=OLD.expected_placement_revision+1))
  ) THEN RAISE EXCEPTION 'Completed Instagram review lacks actual Scheduling result' USING ERRCODE='23514'; END IF;
  IF NEW.execution_state='abandoned' AND EXISTS(SELECT 1 FROM publishing_instagram_review_receipts r WHERE r.workspace_id=OLD.workspace_id AND r.request_id=OLD.id) THEN RAISE EXCEPTION 'Verified Instagram review cannot be abandoned' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.created_transaction_id IS DISTINCT FROM txid_current() OR NEW.execution_state<>'prepared' OR (NEW.started_at<=actual_now AND NEW.started_at>=actual_now-interval '10 seconds' AND NEW.deadline_at>actual_now AND NEW.deadline_at<=NEW.started_at+interval '10 seconds') IS NOT TRUE THEN RAISE EXCEPTION 'Invalid original Instagram review budget' USING ERRCODE='23514'; END IF;
 IF (publishing_instagram_use_manifest_shape(NEW.operator_use_manifest) AND NEW.operator_use_manifest->>'appId'=NEW.app_id AND NEW.operator_use_manifest->>'product'=NEW.product AND NEW.operator_use_manifest->>'graphVersion'=NEW.graph_version AND (NEW.operator_use_manifest->>'reviewedAt')::timestamptz<=NEW.started_at AND NEW.use_manifest_hash=publishing_instagram_use_manifest_hash(NEW.operator_use_manifest)) IS NOT TRUE THEN RAISE EXCEPTION 'Invalid original reviewed-use manifest binding' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM identity_memberships m JOIN publishing_accounts a ON a.workspace_id=m.workspace_id AND a.id=NEW.account_id JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id JOIN identity_audit_events x ON x.workspace_id=a.workspace_id AND x.id=NEW.audit_id
 JOIN planning_campaigns c ON c.workspace_id=a.workspace_id AND c.id=NEW.campaign_id JOIN planning_briefs b ON b.workspace_id=c.workspace_id AND b.id=c.review_brief_id AND b.campaign_id=c.id JOIN planning_campaign_accounts ca ON ca.workspace_id=c.workspace_id AND ca.campaign_id=c.id AND ca.account_id=a.id AND ca.kind='organic'
 JOIN creative_instagram_technical_receipts t ON t.workspace_id=a.workspace_id AND t.id=NEW.technical_receipt_id
 JOIN creative_instagram_copy_approvals d ON d.workspace_id=a.workspace_id AND d.id=NEW.derived_approval_id JOIN identity_memberships dm ON dm.workspace_id=d.workspace_id AND dm.user_id=d.actor_user_id JOIN creative_annotation_revisions da ON da.workspace_id=d.workspace_id AND da.variant_id=d.creative_version_id AND da.id=d.annotation_revision_id
 WHERE m.workspace_id=NEW.workspace_id AND m.user_id=NEW.actor_user_id AND a.provider='instagram' AND a.status='connected' AND a.revision=NEW.account_revision AND a.provider_subject=NEW.professional_subject AND a.credential_id=NEW.credential_id AND a.mode_capabilities->>'instagram_reels'='true'
 AND a.granted_scopes @> ARRAY['instagram_basic','instagram_content_publish','pages_show_list','pages_read_engagement']::text[] AND a.granted_scopes && ARRAY['ads_read','ads_management']::text[]
 AND v.provider='instagram' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL AND v.expires_at>NEW.deadline_at AND v.revision=NEW.credential_revision AND encode(digest(v.sealed_payload,'sha256'),'hex')=NEW.credential_fingerprint
 AND c.state='approved' AND c.archived_at IS NULL AND c.version=NEW.campaign_version AND b.id=NEW.campaign_brief_id AND ca.source_version=NEW.account_source_version
 AND t.media_id=NEW.media_id AND t.media_version=NEW.media_version AND t.object_version_digest=NEW.media_object_version_digest AND t.checksum_sha256=NEW.media_checksum_sha256 AND t.byte_size=NEW.media_bytes AND t.encoder_policy='creative-instagram-h264-copy-v1' AND t.technical_digest=NEW.technical_digest AND t.technical_digest=encode(digest(convert_to(t.technical_facts::text,'UTF8'),'sha256'),'hex')
 AND jsonb_typeof(NEW.material_canonical::jsonb->'caption')='string' AND normalize(NEW.material_canonical::jsonb->>'caption',NFC)=normalize(da.caption,NFC) AND encode(digest(convert_to(da.caption,'UTF8'),'sha256'),'hex')=creative_instagram_copy_material(d.workspace_id,d.media_id,d.creative_version_id)->>'captionSha256'
 AND d.protocol='creative_instagram_derived_approval_v1' AND d.creative_version_id=NEW.creative_version_id AND d.annotation_revision=NEW.source_revision AND d.media_id=NEW.media_id AND d.media_version=NEW.media_version AND d.preparation_id=t.preparation_id AND d.technical_receipt_id=t.id AND d.technical_digest=t.technical_digest AND d.approval_digest=creative_instagram_derived_approval_digest(d) AND d.source_version=encode(digest(creative_instagram_copy_material(d.workspace_id,d.media_id,d.creative_version_id)::text,'sha256'),'hex') AND d.mandatory_disclosures=to_jsonb(NEW.required_disclosures)
 AND x.actor_user_id=NEW.actor_user_id AND x.actor_kind='user' AND x.action='publishing.instagram.review_prepared' AND x.target_type='instagram_review_request' AND x.target_id=NEW.id::text AND x.metadata=jsonb_build_object('kind',NEW.kind)
 FOR SHARE OF m,a,v,c,b,ca,t,d,dm,da;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current original Instagram review parents unavailable' USING ERRCODE='23514'; END IF;
 IF jsonb_typeof(NEW.material_canonical::jsonb) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Instagram original canonical material malformed' USING ERRCODE='23514'; END IF;
 IF NEW.kind='reschedule' THEN
  PERFORM 1 FROM publishing_placements p WHERE p.workspace_id=NEW.workspace_id AND p.id=NEW.placement_id AND p.current_revision=NEW.expected_placement_revision FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Original Instagram reschedule CAS differs' USING ERRCODE='23514'; END IF;
 END IF;
 NEW.request_hash:=publishing_instagram_review_request_hash(NEW);
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_review_request_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_instagram_review_requests FOR EACH ROW EXECUTE FUNCTION publishing_instagram_review_request_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_review_request_no_truncate BEFORE TRUNCATE ON publishing_instagram_review_requests FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_bucket_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Permanent global Instagram bucket identity' USING ERRCODE='55000'; END IF;
 IF (to_jsonb(NEW)-ARRAY['version','last_mutation_transaction_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['version','last_mutation_transaction_id']) OR NEW.version<>OLD.version+1 OR NEW.last_mutation_transaction_id IS DISTINCT FROM txid_current() THEN RAISE EXCEPTION 'Only original bucket operational version may advance' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_bucket_version_guard BEFORE UPDATE OR DELETE ON publishing_instagram_hashtag_buckets FOR EACH ROW EXECUTE FUNCTION publishing_instagram_bucket_version_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_bucket_no_truncate BEFORE TRUNCATE ON publishing_instagram_hashtag_buckets FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();
--> statement-breakpoint
-- Windows are immutable facts anchored to the first genuine attempted request.
-- A parsed resolution aliases its whole unresolved-query window to the actual
-- provider-ID window. Repeated queries/aliases reuse that fixed generation.
CREATE FUNCTION publishing_instagram_active_tag_count(bucket uuid,at_time timestamptz,new_query text DEFAULT NULL,new_known text DEFAULT NULL,new_tag text DEFAULT NULL) RETURNS integer LANGUAGE sql VOLATILE AS $$
 WITH keys AS (
  SELECT 'id:'||w.key_value AS key FROM publishing_instagram_hashtag_windows w WHERE w.bucket_id=bucket AND w.key_kind='id' AND w.count_until>at_time
  UNION SELECT 'query:'||w.key_value FROM publishing_instagram_hashtag_windows w WHERE w.bucket_id=bucket AND w.key_kind='query' AND w.count_until>at_time AND NOT EXISTS(
   SELECT 1 FROM publishing_instagram_hashtag_resolutions r JOIN publishing_instagram_hashtag_attempts a ON a.bucket_id=r.bucket_id AND a.id=r.attempt_id WHERE a.window_id=w.id AND r.result_hash=publishing_instagram_hashtag_resolution_hash(r))
 ) SELECT count(*)::integer FROM (SELECT DISTINCT key FROM keys LIMIT 31) bounded
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_lock_bucket(target_bucket uuid) RETURNS publishing_instagram_hashtag_buckets LANGUAGE plpgsql VOLATILE AS $$
DECLARE current_bucket publishing_instagram_hashtag_buckets;
BEGIN
 -- A real row write is intentional: REPEATABLE READ/SERIALIZABLE waiters must
 -- serialize or fail40001, never count an old snapshot after a lock-only wait.
 UPDATE publishing_instagram_hashtag_buckets b SET version=b.version+1,last_mutation_transaction_id=txid_current() WHERE b.id=target_bucket RETURNING * INTO current_bucket;
 IF NOT FOUND THEN RAISE EXCEPTION 'Original Instagram bucket unavailable' USING ERRCODE='23514'; END IF;
 RETURN current_bucket;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_choose_tag_window(target_bucket uuid,kind text,identity_value text,first_attempt uuid,original_deadline timestamptz) RETURNS publishing_instagram_hashtag_windows LANGUAGE plpgsql VOLATILE AS $$
DECLARE current_window publishing_instagram_hashtag_windows;current_bucket publishing_instagram_hashtag_buckets;tag_window publishing_instagram_hashtag_windows;actual_now timestamptz:=clock_timestamp();
BEGIN
 SELECT * INTO current_bucket FROM publishing_instagram_hashtag_buckets b WHERE b.id=target_bucket;
 IF current_bucket.id IS NULL OR current_bucket.version<1 OR current_bucket.last_mutation_transaction_id IS DISTINCT FROM txid_current() THEN RAISE EXCEPTION 'Window requires actual serialized bucket write' USING ERRCODE='23514'; END IF;
 SELECT * INTO current_window FROM publishing_instagram_hashtag_windows w WHERE w.bucket_id=target_bucket AND w.key_kind=kind AND w.key_value=identity_value ORDER BY w.generation DESC LIMIT 1;
 IF current_window.id IS NOT NULL AND current_window.count_until>actual_now THEN
  -- No timer is renewed. Near the original boundary, fail closed rather than
  -- let a request whose original budget crosses it claim the old generation.
  IF current_window.count_until<=original_deadline THEN RAISE EXCEPTION 'Instagram original tag window boundary unavailable' USING ERRCODE='23514',CONSTRAINT='publishing_instagram_hashtag_window_boundary'; END IF;
  RETURN current_window;
 END IF;
 INSERT INTO publishing_instagram_hashtag_windows(id,bucket_id,key_kind,key_value,generation,first_attempt_id,anchor_deadline_at,count_until)
 VALUES(gen_random_uuid(),target_bucket,kind,identity_value,coalesce(current_window.generation,0)+1,first_attempt,original_deadline,original_deadline+interval '168 hours') RETURNING * INTO current_window;
 RETURN current_window;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_window_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_bucket publishing_instagram_hashtag_buckets;prior publishing_instagram_hashtag_windows;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable original Instagram tag window' USING ERRCODE='55000'; END IF;
 SELECT * INTO current_bucket FROM publishing_instagram_hashtag_buckets b WHERE b.id=NEW.bucket_id;
 SELECT * INTO prior FROM publishing_instagram_hashtag_windows w WHERE w.bucket_id=NEW.bucket_id AND w.key_kind=NEW.key_kind AND w.key_value=NEW.key_value ORDER BY w.generation DESC LIMIT 1;
 IF current_bucket.id IS NULL OR current_bucket.version<1 OR current_bucket.last_mutation_transaction_id IS DISTINCT FROM txid_current() OR NEW.created_transaction_id IS DISTINCT FROM txid_current() OR NEW.generation<>coalesce(prior.generation,0)+1 OR (prior.id IS NOT NULL AND prior.count_until>clock_timestamp()) OR NEW.created_at>clock_timestamp() OR NEW.count_until<=clock_timestamp() THEN RAISE EXCEPTION 'Original fixed tag window generation differs' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_window_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_instagram_hashtag_windows FOR EACH ROW EXECUTE FUNCTION publishing_instagram_window_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_window_no_truncate BEFORE TRUNCATE ON publishing_instagram_hashtag_windows FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_window_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original_attempt publishing_instagram_hashtag_attempts;
BEGIN
 SELECT * INTO original_attempt FROM publishing_instagram_hashtag_attempts a WHERE a.bucket_id=NEW.bucket_id AND a.id=NEW.first_attempt_id;
 IF original_attempt.id IS NULL OR original_attempt.intent_hash IS DISTINCT FROM publishing_instagram_hashtag_attempt_hash(original_attempt) OR NEW.anchor_deadline_at IS DISTINCT FROM original_attempt.original_deadline_at OR NEW.count_until IS DISTINCT FROM NEW.anchor_deadline_at+interval '168 hours' OR NOT (
  (NEW.key_kind='query' AND original_attempt.window_id=NEW.id AND original_attempt.known_hashtag_id IS NULL AND original_attempt.unresolved_query_hash=NEW.key_value AND original_attempt.created_transaction_id=NEW.created_transaction_id)
  OR (NEW.key_kind='id' AND ((original_attempt.window_id=NEW.id AND original_attempt.known_hashtag_id=NEW.key_value AND original_attempt.created_transaction_id=NEW.created_transaction_id) OR EXISTS(SELECT 1 FROM publishing_instagram_hashtag_resolutions r JOIN publishing_instagram_hashtag_attempts resolved_attempt ON resolved_attempt.bucket_id=r.bucket_id AND resolved_attempt.id=r.attempt_id JOIN publishing_instagram_hashtag_windows query_window ON query_window.bucket_id=r.bucket_id AND query_window.id=resolved_attempt.window_id WHERE r.bucket_id=NEW.bucket_id AND r.canonical_window_id=NEW.id AND r.hashtag_id=NEW.key_value AND r.created_transaction_id=NEW.created_transaction_id AND r.result_hash=publishing_instagram_hashtag_resolution_hash(r) AND resolved_attempt.intent_hash=publishing_instagram_hashtag_attempt_hash(resolved_attempt) AND query_window.key_kind='query' AND query_window.first_attempt_id=original_attempt.id AND query_window.anchor_deadline_at=NEW.anchor_deadline_at)))) THEN RAISE EXCEPTION 'Fixed tag window lacks its genuine first attempted request/proof' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER publishing_instagram_window_commit_guard AFTER INSERT ON publishing_instagram_hashtag_windows DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publishing_instagram_window_commit_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_bucket_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM publishing_instagram_hashtag_attempts a WHERE a.bucket_id=NEW.id AND a.created_transaction_id=txid_current() AND a.intent_hash=publishing_instagram_hashtag_attempt_hash(a)) AND NOT EXISTS(SELECT 1 FROM publishing_instagram_hashtag_resolutions r WHERE r.bucket_id=NEW.id AND r.created_transaction_id=txid_current() AND r.result_hash=publishing_instagram_hashtag_resolution_hash(r)) THEN RAISE EXCEPTION 'Operational bucket write requires an actual attempt/resolution' USING ERRCODE='23514'; END IF;
 IF publishing_instagram_active_tag_count(NEW.id,clock_timestamp())>30 THEN RAISE EXCEPTION 'Instagram global distinct-tag window unavailable' USING ERRCODE='23514',CONSTRAINT='publishing_instagram_hashtag_budget_exhausted'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER publishing_instagram_bucket_commit_guard AFTER UPDATE ON publishing_instagram_hashtag_buckets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publishing_instagram_bucket_commit_guard();
--> statement-breakpoint
-- This metadata pins the first genuine deployment app. It grants no approval,
-- quota or provider authority. Changing apps without an identity-mapping policy
-- is unavailable; a new app must never manufacture another thirty-tag window.
CREATE FUNCTION publishing_instagram_deployment_pin_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable Instagram deployment identity' USING ERRCODE='55000'; END IF;
 IF (NEW.created_transaction_id=txid_current() AND NEW.created_at BETWEEN clock_timestamp()-interval '25 seconds' AND clock_timestamp()+interval '1 second') IS NOT TRUE THEN RAISE EXCEPTION 'Instagram deployment original birth differs' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_deployment_pin_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_instagram_deployment_pins FOR EACH ROW EXECUTE FUNCTION publishing_instagram_deployment_pin_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_deployment_pin_no_truncate BEFORE TRUNCATE ON publishing_instagram_deployment_pins FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_deployment_pin_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM publishing_instagram_hashtag_attempts a JOIN publishing_instagram_hashtag_buckets b ON b.id=a.bucket_id WHERE b.product=NEW.product AND b.app_id=NEW.app_id AND a.created_transaction_id=NEW.created_transaction_id AND a.intent_hash=publishing_instagram_hashtag_attempt_hash(a)) THEN RAISE EXCEPTION 'Deployment pin requires an actual original tag attempt' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER publishing_instagram_deployment_pin_commit_guard AFTER INSERT ON publishing_instagram_deployment_pins DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publishing_instagram_deployment_pin_commit_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_hashtag_attempt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original_request publishing_instagram_review_requests; original_op publishing_pilot_post_operations; original_phase publishing_pilot_post_phases; original_review publishing_instagram_review_receipts; bucket publishing_instagram_hashtag_buckets; actual_now timestamptz; expected_app text; expected_subject text; deployment publishing_instagram_deployment_pins; tag_window publishing_instagram_hashtag_windows; resolved_id text;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable original Instagram tag intent' USING ERRCODE='55000'; END IF;
 IF NEW.created_transaction_id IS DISTINCT FROM txid_current() THEN RAISE EXCEPTION 'Original Instagram intent transaction differs' USING ERRCODE='23514'; END IF;
 IF NEW.origin_kind='review' THEN
  SELECT * INTO original_request FROM publishing_instagram_review_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.review_request_id FOR SHARE;
  IF NOT FOUND OR original_request.execution_state<>'prepared' OR original_request.created_transaction_id<>txid_current() OR original_request.request_hash IS DISTINCT FROM publishing_instagram_review_request_hash(original_request) OR NEW.approved_hashtag IS DISTINCT FROM original_request.approved_hashtag OR NEW.request_digest IS DISTINCT FROM original_request.request_hash OR NEW.credential_fingerprint IS DISTINCT FROM original_request.credential_fingerprint OR NEW.use_manifest_hash IS DISTINCT FROM original_request.use_manifest_hash OR NEW.original_deadline_at IS DISTINCT FROM original_request.deadline_at THEN RAISE EXCEPTION 'Instagram intent original review differs' USING ERRCODE='23514'; END IF;
  expected_app:=original_request.app_id;expected_subject:=original_request.professional_subject;
 ELSE
  SELECT * INTO original_op FROM publishing_pilot_post_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id FOR SHARE;
  SELECT * INTO original_phase FROM publishing_pilot_post_phases WHERE workspace_id=NEW.workspace_id AND operation_id=NEW.operation_id AND id=NEW.phase_id FOR SHARE;
  IF original_op.id IS NULL OR original_phase.id IS NULL OR original_op.protocol<>'pilot_publishing_post_v3' OR original_phase.protocol<>'pilot_publishing_post_v3' OR original_phase.job_fence IS DISTINCT FROM NEW.job_fence OR original_phase.kind NOT IN ('preflight','verify') OR NEW.request_digest IS DISTINCT FROM original_phase.request_digest OR NEW.credential_fingerprint IS DISTINCT FROM original_phase.observed_credential_fingerprint THEN RAISE EXCEPTION 'Instagram intent original phase differs' USING ERRCODE='23514'; END IF;
  SELECT * INTO original_review FROM publishing_instagram_review_receipts WHERE workspace_id=NEW.workspace_id AND id=original_op.instagram_review_id;
  IF NOT FOUND OR NEW.approved_hashtag IS DISTINCT FROM original_review.approved_hashtag OR NEW.use_manifest_hash IS DISTINCT FROM original_review.use_manifest_hash THEN RAISE EXCEPTION 'Instagram intent original review binding differs' USING ERRCODE='23514'; END IF;
  expected_app:=original_review.app_id;expected_subject:=original_review.professional_subject;
 END IF;
 PERFORM 1 FROM identity_audit_events x WHERE x.workspace_id=NEW.workspace_id AND x.id=NEW.audit_id AND x.action='publishing.instagram.tag_attempted' AND x.target_type='instagram_hashtag_attempt' AND x.target_id=NEW.id::text AND x.metadata=jsonb_build_object('origin',NEW.origin_kind) AND ((NEW.origin_kind='review' AND x.actor_kind='user' AND x.actor_user_id=original_request.actor_user_id) OR (NEW.origin_kind='phase' AND x.actor_kind='system' AND x.actor_user_id IS NULL));
 IF NOT FOUND THEN RAISE EXCEPTION 'Instagram intent original audit differs' USING ERRCODE='23514'; END IF;
 -- The pin is checked only after genuine original request/phase/audit checks.
 -- A failed/uncertain request cannot delete an already committed pin or budget.
 INSERT INTO publishing_instagram_deployment_pins(product,app_id) VALUES('instagram_facebook_login_page_linked',expected_app) ON CONFLICT(product) DO NOTHING;
 SELECT * INTO deployment FROM publishing_instagram_deployment_pins WHERE product='instagram_facebook_login_page_linked' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Concurrent Instagram deployment identity requires definite rollback' USING ERRCODE='40001'; END IF;
 IF deployment.app_id IS DISTINCT FROM expected_app THEN RAISE EXCEPTION 'Instagram deployment app identity unavailable' USING ERRCODE='23514',CONSTRAINT='publishing_instagram_deployment_app_changed'; END IF;
 -- All tenant/domain locks above precede the only global bucket lock. No HTTP or
 -- another tenant lock may be acquired by the producer after this point.
 SELECT * INTO bucket FROM publishing_instagram_hashtag_buckets WHERE id=NEW.bucket_id AND product='instagram_facebook_login_page_linked' AND app_id=expected_app AND professional_subject=expected_subject;
 IF FOUND THEN bucket:=publishing_instagram_lock_bucket(bucket.id); END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Instagram global bucket original subject differs' USING ERRCODE='23514'; END IF;
 actual_now:=clock_timestamp();
 IF (NEW.prepared_at<=actual_now AND NEW.prepared_at>=actual_now-interval '25 seconds' AND NEW.original_deadline_at>actual_now AND NEW.original_deadline_at>NEW.prepared_at AND NEW.original_deadline_at<=NEW.prepared_at+interval '25 seconds') IS NOT TRUE THEN RAISE EXCEPTION 'Instagram intent original deadline differs' USING ERRCODE='23514'; END IF;
 IF NEW.known_hashtag_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM publishing_instagram_hashtag_resolutions r WHERE r.app_id=bucket.app_id AND r.professional_subject=bucket.professional_subject AND r.approved_hashtag=NEW.approved_hashtag AND r.hashtag_id=NEW.known_hashtag_id) THEN RAISE EXCEPTION 'Instagram known tag requires original parsed mapping' USING ERRCODE='23514'; END IF;
 SELECT r.hashtag_id INTO resolved_id FROM publishing_instagram_hashtag_resolutions r WHERE r.bucket_id=bucket.id AND r.app_id=expected_app AND r.professional_subject=expected_subject AND r.approved_hashtag=NEW.approved_hashtag AND r.result_hash=publishing_instagram_hashtag_resolution_hash(r) ORDER BY r.observed_at,r.id LIMIT 1;
 IF NEW.known_hashtag_id IS NULL THEN NEW.known_hashtag_id:=resolved_id; END IF;
 tag_window:=publishing_instagram_choose_tag_window(bucket.id,CASE WHEN NEW.known_hashtag_id IS NULL THEN 'query' ELSE 'id' END,coalesce(NEW.known_hashtag_id,NEW.unresolved_query_hash),NEW.id,NEW.original_deadline_at);
 NEW.window_id:=tag_window.id;NEW.count_until:=tag_window.count_until;
 IF publishing_instagram_active_tag_count(bucket.id,actual_now,NEW.unresolved_query_hash,NEW.known_hashtag_id,NEW.approved_hashtag)>30 THEN RAISE EXCEPTION 'Instagram global distinct-tag window unavailable' USING ERRCODE='23514',CONSTRAINT='publishing_instagram_hashtag_budget_exhausted'; END IF;
 NEW.intent_hash:=publishing_instagram_hashtag_attempt_hash(NEW);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_hashtag_attempt_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_instagram_hashtag_attempts FOR EACH ROW EXECUTE FUNCTION publishing_instagram_hashtag_attempt_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_hashtag_attempt_no_truncate BEFORE TRUNCATE ON publishing_instagram_hashtag_attempts FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_hashtag_resolution_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE attempt publishing_instagram_hashtag_attempts;bucket publishing_instagram_hashtag_buckets;tag_window publishing_instagram_hashtag_windows;actual_now timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable original Instagram tag resolution' USING ERRCODE='55000'; END IF;
 SELECT * INTO attempt FROM publishing_instagram_hashtag_attempts WHERE workspace_id=NEW.workspace_id AND id=NEW.attempt_id FOR SHARE;
 IF NOT FOUND OR attempt.created_transaction_id=txid_current() OR attempt.intent_hash IS DISTINCT FROM publishing_instagram_hashtag_attempt_hash(attempt) OR NEW.approved_hashtag IS DISTINCT FROM attempt.approved_hashtag OR NEW.created_transaction_id IS DISTINCT FROM txid_current() OR (NEW.observed_at>=attempt.prepared_at AND NEW.observed_at<=actual_now AND NEW.observed_at<=attempt.original_deadline_at) IS NOT TRUE THEN RAISE EXCEPTION 'Instagram resolution original committed intent differs' USING ERRCODE='23514',DETAIL=jsonb_build_object('attempt_found',attempt.id IS NOT NULL,'different_transaction',attempt.created_transaction_id IS DISTINCT FROM txid_current(),'intent_hash_matches',attempt.intent_hash IS NOT DISTINCT FROM publishing_instagram_hashtag_attempt_hash(attempt),'tag_matches',NEW.approved_hashtag IS NOT DISTINCT FROM attempt.approved_hashtag,'birth_matches',NEW.created_transaction_id IS NOT DISTINCT FROM txid_current(),'observed_after_prepare',NEW.observed_at>=attempt.prepared_at,'observed_not_future',NEW.observed_at<=actual_now,'observed_before_deadline',NEW.observed_at<=attempt.original_deadline_at)::text; END IF;
 PERFORM 1 FROM identity_audit_events x WHERE x.workspace_id=NEW.workspace_id AND x.id=NEW.audit_id AND x.action='publishing.instagram.hashtag_resolved' AND x.target_type='instagram_hashtag_resolution' AND x.target_id=NEW.id::text AND x.metadata='{}'::jsonb AND ((attempt.origin_kind='review' AND x.actor_kind='user' AND x.actor_user_id=(SELECT actor_user_id FROM publishing_instagram_review_requests WHERE workspace_id=attempt.workspace_id AND id=attempt.review_request_id)) OR (attempt.origin_kind='phase' AND x.actor_kind='system' AND x.actor_user_id IS NULL));
 IF NOT FOUND THEN RAISE EXCEPTION 'Instagram resolution original audit differs' USING ERRCODE='23514'; END IF;
 SELECT * INTO bucket FROM publishing_instagram_hashtag_buckets WHERE id=attempt.bucket_id AND app_id=NEW.app_id AND professional_subject=NEW.professional_subject AND product='instagram_facebook_login_page_linked';
 IF FOUND THEN bucket:=publishing_instagram_lock_bucket(bucket.id); END IF;
 IF NOT FOUND OR NEW.graph_version<>'v27.0' OR (attempt.known_hashtag_id IS NOT NULL AND attempt.known_hashtag_id<>NEW.hashtag_id) OR EXISTS(SELECT 1 FROM publishing_instagram_hashtag_resolutions r WHERE r.app_id=bucket.app_id AND r.professional_subject=bucket.professional_subject AND r.approved_hashtag=NEW.approved_hashtag AND r.hashtag_id<>NEW.hashtag_id) THEN RAISE EXCEPTION 'Instagram resolution conflicts with exact original mapping' USING ERRCODE='23514'; END IF;
 SELECT * INTO STRICT tag_window FROM publishing_instagram_hashtag_windows w WHERE w.bucket_id=bucket.id AND w.id=attempt.window_id;
 tag_window:=publishing_instagram_choose_tag_window(bucket.id,'id',NEW.hashtag_id,tag_window.first_attempt_id,tag_window.anchor_deadline_at);
 NEW.bucket_id:=bucket.id;NEW.canonical_window_id:=tag_window.id;
 NEW.result_hash:=publishing_instagram_hashtag_resolution_hash(NEW);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_hashtag_resolution_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_instagram_hashtag_resolutions FOR EACH ROW EXECUTE FUNCTION publishing_instagram_hashtag_resolution_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_hashtag_resolution_no_truncate BEFORE TRUNCATE ON publishing_instagram_hashtag_resolutions FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();

--> statement-breakpoint
CREATE FUNCTION publishing_instagram_review_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original_request publishing_instagram_review_requests;attempt publishing_instagram_hashtag_attempts;resolution publishing_instagram_hashtag_resolutions;actual_now timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable original Instagram review receipt' USING ERRCODE='55000'; END IF;
 SELECT * INTO original_request FROM publishing_instagram_review_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.request_id FOR SHARE;
 IF NOT FOUND OR original_request.execution_state<>'prepared' OR original_request.created_transaction_id=txid_current() OR original_request.request_hash IS DISTINCT FROM publishing_instagram_review_request_hash(original_request) OR original_request.deadline_at<=actual_now OR NEW.created_transaction_id IS DISTINCT FROM txid_current() THEN RAISE EXCEPTION 'Instagram review receipt requires live committed original request' USING ERRCODE='23514'; END IF;
 IF ROW(NEW.actor_user_id,NEW.actor_session_hash,NEW.session_key_id,NEW.account_id,NEW.account_revision,NEW.account_source_version,NEW.credential_id,NEW.credential_revision,NEW.credential_fingerprint,NEW.app_id,NEW.graph_version,NEW.facebook_user_id,NEW.page_id,NEW.professional_subject,NEW.campaign_id,NEW.campaign_version,NEW.campaign_brief_id,NEW.material_digest,NEW.approved_hashtag,NEW.required_disclosures,NEW.use_manifest_hash,NEW.contract_revision,NEW.technical_receipt_id,NEW.technical_digest,NEW.derived_approval_id) IS DISTINCT FROM ROW(original_request.actor_user_id,original_request.actor_session_hash,original_request.session_key_id,original_request.account_id,original_request.account_revision,original_request.account_source_version,original_request.credential_id,original_request.credential_revision,original_request.credential_fingerprint,original_request.app_id,original_request.graph_version,original_request.facebook_user_id,original_request.page_id,original_request.professional_subject,original_request.campaign_id,original_request.campaign_version,original_request.campaign_brief_id,original_request.material_digest,original_request.approved_hashtag,original_request.required_disclosures,original_request.use_manifest_hash,original_request.contract_revision,original_request.technical_receipt_id,original_request.technical_digest,original_request.derived_approval_id) THEN RAISE EXCEPTION 'Instagram review receipt original identity differs' USING ERRCODE='23514'; END IF;
 IF (NEW.observed_at>=original_request.started_at AND NEW.observed_at<=actual_now AND NEW.observed_at<=original_request.deadline_at AND NEW.expires_at=NEW.observed_at+interval '5 minutes' AND NEW.quota_observed_at>=original_request.started_at AND NEW.quota_observed_at<=NEW.observed_at AND NEW.quota_usage>=0 AND NEW.quota_usage<NEW.quota_total AND NEW.quota_duration=86400) IS NOT TRUE THEN RAISE EXCEPTION 'Instagram review receipt actual observation/budget differs' USING ERRCODE='23514'; END IF;
 SELECT * INTO attempt FROM publishing_instagram_hashtag_attempts WHERE workspace_id=NEW.workspace_id AND id=NEW.tag_attempt_id;
 SELECT * INTO resolution FROM publishing_instagram_hashtag_resolutions WHERE workspace_id=NEW.workspace_id AND id=NEW.resolution_id;
 IF attempt.id IS NULL OR resolution.id IS NULL OR attempt.origin_kind<>'review' OR attempt.review_request_id IS DISTINCT FROM original_request.id OR attempt.request_digest IS DISTINCT FROM original_request.request_hash OR attempt.created_transaction_id IS DISTINCT FROM original_request.created_transaction_id OR attempt.intent_hash IS DISTINCT FROM publishing_instagram_hashtag_attempt_hash(attempt) OR resolution.attempt_id IS DISTINCT FROM attempt.id OR resolution.approved_hashtag IS DISTINCT FROM NEW.approved_hashtag OR resolution.hashtag_id IS DISTINCT FROM NEW.hashtag_id OR resolution.app_id IS DISTINCT FROM NEW.app_id OR resolution.professional_subject IS DISTINCT FROM NEW.professional_subject OR resolution.graph_version IS DISTINCT FROM NEW.graph_version OR resolution.result_hash IS DISTINCT FROM publishing_instagram_hashtag_resolution_hash(resolution) THEN RAISE EXCEPTION 'Instagram review receipt parsed tag proof differs' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM identity_memberships m JOIN publishing_accounts a ON a.workspace_id=m.workspace_id AND a.id=NEW.account_id JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=NEW.credential_id JOIN planning_campaigns c ON c.workspace_id=a.workspace_id AND c.id=NEW.campaign_id JOIN planning_briefs b ON b.workspace_id=c.workspace_id AND b.id=c.review_brief_id AND b.campaign_id=c.id JOIN planning_campaign_accounts ca ON ca.workspace_id=c.workspace_id AND ca.campaign_id=c.id AND ca.account_id=a.id AND ca.kind='organic' JOIN creative_instagram_technical_receipts t ON t.workspace_id=a.workspace_id AND t.id=NEW.technical_receipt_id JOIN creative_instagram_copy_approvals d ON d.workspace_id=a.workspace_id AND d.id=NEW.derived_approval_id JOIN identity_memberships dm ON dm.workspace_id=d.workspace_id AND dm.user_id=d.actor_user_id JOIN creative_annotation_revisions da ON da.workspace_id=d.workspace_id AND da.variant_id=d.creative_version_id AND da.id=d.annotation_revision_id JOIN identity_audit_events x ON x.workspace_id=a.workspace_id AND x.id=NEW.audit_id
 WHERE m.workspace_id=NEW.workspace_id AND m.user_id=NEW.actor_user_id AND a.provider='instagram' AND a.status='connected' AND a.revision=NEW.account_revision AND a.provider_subject=NEW.professional_subject AND a.credential_id=NEW.credential_id AND a.mode_capabilities->>'instagram_reels'='true'
 AND NEW.granted_scopes @> a.granted_scopes AND a.granted_scopes @> NEW.granted_scopes AND cardinality(NEW.granted_scopes)=cardinality(a.granted_scopes)
 AND v.provider='instagram' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL AND v.expires_at=NEW.user_expires_at AND v.expires_at>original_request.deadline_at AND v.revision=NEW.credential_revision AND encode(digest(v.sealed_payload,'sha256'),'hex')=NEW.credential_fingerprint
 AND c.state='approved' AND c.archived_at IS NULL AND c.version=NEW.campaign_version AND b.id=NEW.campaign_brief_id AND ca.source_version=NEW.account_source_version
 AND t.media_id=original_request.media_id AND t.media_version=original_request.media_version AND t.object_version_digest=original_request.media_object_version_digest AND t.checksum_sha256=original_request.media_checksum_sha256 AND t.byte_size=original_request.media_bytes AND t.encoder_policy='creative-instagram-h264-copy-v1' AND t.technical_digest=NEW.technical_digest AND t.technical_digest=encode(digest(convert_to(t.technical_facts::text,'UTF8'),'sha256'),'hex')
 AND jsonb_typeof(original_request.material_canonical::jsonb->'caption')='string' AND normalize(original_request.material_canonical::jsonb->>'caption',NFC)=normalize(da.caption,NFC) AND encode(digest(convert_to(da.caption,'UTF8'),'sha256'),'hex')=creative_instagram_copy_material(d.workspace_id,d.media_id,d.creative_version_id)->>'captionSha256'
 AND d.protocol='creative_instagram_derived_approval_v1' AND d.creative_version_id=original_request.creative_version_id AND d.annotation_revision=original_request.source_revision AND d.media_id=original_request.media_id AND d.media_version=original_request.media_version AND d.preparation_id=t.preparation_id AND d.technical_receipt_id=t.id AND d.technical_digest=t.technical_digest AND d.approval_digest=creative_instagram_derived_approval_digest(d) AND d.source_version=encode(digest(creative_instagram_copy_material(d.workspace_id,d.media_id,d.creative_version_id)::text,'sha256'),'hex') AND d.mandatory_disclosures=to_jsonb(NEW.required_disclosures)
 AND x.actor_user_id=NEW.actor_user_id AND x.actor_kind='user' AND x.action='publishing.instagram.reviewed' AND x.target_type='instagram_review_receipt' AND x.target_id=NEW.id::text AND x.metadata='{}'::jsonb
 FOR SHARE OF m,a,v,c,b,ca,t,d,dm,da;
 IF NOT FOUND THEN RAISE EXCEPTION 'Current Instagram review receipt parents unavailable' USING ERRCODE='23514'; END IF;
 NEW.result_hash:=publishing_instagram_review_receipt_hash(NEW);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_review_receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_instagram_review_receipts FOR EACH ROW EXECUTE FUNCTION publishing_instagram_review_receipt_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_review_receipt_no_truncate BEFORE TRUNCATE ON publishing_instagram_review_receipts FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_snapshot_context(v jsonb) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE c jsonb;
BEGIN
 IF jsonb_typeof(v->'_slowlane_instagram_reels_v1') IS DISTINCT FROM 'string' THEN RETURN NULL; END IF;
 c:=(v->>'_slowlane_instagram_reels_v1')::jsonb;
 IF (jsonb_typeof(c)='object' AND (SELECT count(*)=9 FROM jsonb_object_keys(c)) AND c->>'protocol'='instagram_reels_snapshot_v1' AND jsonb_typeof(c->'reviewReceiptId')='string' AND c->>'reviewReceiptId' ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' AND jsonb_typeof(c->'reviewReceiptDigest')='string' AND c->>'reviewReceiptDigest' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(c->'materialDigest')='string' AND c->>'materialDigest' ~ '^[a-f0-9]{64}$' AND c->>'selectedHashtag' ~ '^#[A-Za-z0-9_]{1,100}$' AND jsonb_typeof(c->'hashtagId')='string' AND c->>'hashtagId' ~ '^[1-9][0-9]{0,63}$' AND jsonb_typeof(c->'useManifestHash')='string' AND c->>'useManifestHash' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(c->'contractRevision')='string' AND c->>'contractRevision' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(c->'expiresAt')='string') IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN c;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $$;
--> statement-breakpoint
-- The producer supplies exact existing canonicalSnapshot() UTF8 bytes. The
-- hash is over those bytes; this projection checks JSON values, not equivalence
-- between PostgreSQL jsonb serialization and JavaScript JSON.stringify.
CREATE FUNCTION publishing_instagram_snapshot_material(r publishing_placement_snapshots) RETURNS jsonb LANGUAGE sql IMMUTABLE STRICT SET TimeZone='UTC' AS $$
 SELECT jsonb_build_object(
 'creativeVersionId',r.creative_version_id,'mediaId',r.media_id,'mediaSha256',lower(r.media_sha256),'mediaBytes',r.media_bytes,'mediaContentType',r.media_content_type,
 'accountId',r.account_id,'mode',r.mode,'caption',normalize(r.caption,NFC),'audience',r.audience,'disclosures',r.disclosures,'disclosurePolicyRevision',r.disclosure_policy_revision,'sourceRevision',r.source_revision,
 'providerOptions',r.provider_options-'_slowlane_instagram_reels_v1','scheduledAt',to_char(r.scheduled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'timeZone',r.time_zone,'chosenOffset',r.chosen_offset,
 'assetVersion',r.asset_version,'immutableObjectVersion',r.immutable_object_version,'executionApprovalId',r.execution_approval_id,'provenanceSourceId',r.provenance_source_id,'provenanceApprovalDigest',r.provenance_approval_digest,
 'accountSourceVersion',r.account_source_version,'campaignId',r.campaign_id,'campaignVersion',r.campaign_version,'campaignBriefId',r.campaign_brief_id)
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_snapshot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE receipt publishing_instagram_review_receipts;request publishing_instagram_review_requests;c jsonb;technical jsonb;actual_now timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable original Instagram snapshot proof' USING ERRCODE='55000'; END IF;
 IF NEW.mode<>'instagram_reels' THEN
  IF NEW.instagram_review_id IS NOT NULL THEN RAISE EXCEPTION 'Non-Instagram snapshot cannot consume Instagram receipt' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 -- INSERT-only authority is intentional: historical canonical25 IG rows remain
 -- NULL/ineligible; migration does not fabricate or invalidate their old facts.
 c:=publishing_instagram_snapshot_context(NEW.provider_options);
 IF NEW.instagram_review_id IS NULL OR c IS NULL THEN RAISE EXCEPTION 'New Instagram snapshot requires genuine original review receipt' USING ERRCODE='23514'; END IF;
 SELECT * INTO receipt FROM publishing_instagram_review_receipts WHERE workspace_id=NEW.workspace_id AND id=NEW.instagram_review_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Instagram snapshot receipt is unavailable' USING ERRCODE='23514'; END IF;
 SELECT * INTO request FROM publishing_instagram_review_requests WHERE workspace_id=NEW.workspace_id AND id=receipt.request_id FOR SHARE;
 IF NOT FOUND OR request.execution_state<>'prepared' OR receipt.created_transaction_id<>txid_current() OR receipt.result_hash IS DISTINCT FROM publishing_instagram_review_receipt_hash(receipt) OR request.request_hash IS DISTINCT FROM publishing_instagram_review_request_hash(request) OR receipt.expires_at<=actual_now OR request.deadline_at<=actual_now THEN RAISE EXCEPTION 'Instagram snapshot original review is stale or unbound' USING ERRCODE='23514'; END IF;
 IF ROW(NEW.account_id,NEW.account_source_version,NEW.review_author_user_id,NEW.campaign_id,NEW.campaign_version,NEW.campaign_brief_id,NEW.media_id,NEW.asset_version,NEW.media_sha256,NEW.media_bytes) IS DISTINCT FROM ROW(request.account_id,request.account_source_version,request.actor_user_id,request.campaign_id,request.campaign_version,request.campaign_brief_id,request.media_id,request.media_version::text,request.media_checksum_sha256,request.media_bytes) OR NEW.audience<>'public' OR NEW.media_content_type<>'video/mp4' OR NEW.immutable_object_version IS NULL OR encode(digest(convert_to(NEW.immutable_object_version,'UTF8'),'sha256'),'hex') IS DISTINCT FROM request.media_object_version_digest OR NEW.disclosures<>to_jsonb(request.required_disclosures) OR (NEW.review_expires_at>actual_now AND NEW.review_expires_at<=receipt.expires_at) IS NOT TRUE OR NOT (request.approved_hashtag=ANY(regexp_split_to_array(NEW.caption,'[[:space:]]+'))) THEN RAISE EXCEPTION 'Instagram snapshot actual original material differs' USING ERRCODE='23514'; END IF;
 IF NEW.scheduled_at IS DISTINCT FROM date_trunc('milliseconds',NEW.scheduled_at) OR request.material_canonical::jsonb IS DISTINCT FROM publishing_instagram_snapshot_material(NEW) THEN RAISE EXCEPTION 'Instagram complete original material differs' USING ERRCODE='23514'; END IF;
 IF c->>'reviewReceiptId'<>receipt.id::text OR c->>'reviewReceiptDigest'<>receipt.result_hash OR c->>'materialDigest'<>request.material_digest OR c->>'selectedHashtag'<>request.approved_hashtag OR c->>'hashtagId'<>receipt.hashtag_id OR c->>'useManifestHash'<>request.use_manifest_hash OR c->>'contractRevision'<>request.contract_revision OR (c->>'expiresAt')::timestamptz IS DISTINCT FROM receipt.expires_at THEN RAISE EXCEPTION 'Instagram snapshot private review context differs' USING ERRCODE='23514'; END IF;
 IF jsonb_typeof(NEW.provider_options->'_slowlane_instagram_technical_v1') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Instagram snapshot technical context missing' USING ERRCODE='23514'; END IF;
 BEGIN technical:=(NEW.provider_options->>'_slowlane_instagram_technical_v1')::jsonb;EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Instagram snapshot technical context malformed' USING ERRCODE='23514'; END;
 IF (jsonb_typeof(technical)='object' AND (SELECT count(*)=5 FROM jsonb_object_keys(technical)) AND technical->>'receiptId'=request.technical_receipt_id::text AND technical->>'technicalDigest'=request.technical_digest AND technical->>'policy'='creative-instagram-h264-copy-v1' AND technical->>'distributionProtocol'='creative_instagram_derived_v1' AND technical->>'approvalId'=request.derived_approval_id::text) IS NOT TRUE THEN RAISE EXCEPTION 'Instagram snapshot actual technical proof differs' USING ERRCODE='23514'; END IF;
 IF ROW(NEW.creative_version_id,NEW.source_revision,NEW.execution_approval_id) IS DISTINCT FROM ROW(request.creative_version_id,request.source_revision,request.derived_approval_id) OR NOT EXISTS(SELECT 1 FROM creative_instagram_copy_approvals d WHERE d.workspace_id=NEW.workspace_id AND d.id=request.derived_approval_id AND d.preparation_id=NEW.provenance_source_id AND d.approval_digest=NEW.provenance_approval_digest AND d.approval_digest=creative_instagram_derived_approval_digest(d)) THEN RAISE EXCEPTION 'Instagram snapshot derived approval differs' USING ERRCODE='23514'; END IF;
 IF (request.kind='create' AND NEW.revision<>1) OR (request.kind='reschedule' AND (NEW.placement_id IS DISTINCT FROM request.placement_id OR NEW.revision IS DISTINCT FROM request.expected_placement_revision+1)) THEN RAISE EXCEPTION 'Instagram snapshot original reschedule CAS differs' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_snapshot_insert_guard BEFORE INSERT ON publishing_placement_snapshots FOR EACH ROW EXECUTE FUNCTION publishing_instagram_snapshot_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_request_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_request publishing_instagram_review_requests;
BEGIN
 SELECT * INTO current_request FROM publishing_instagram_review_requests WHERE workspace_id=NEW.workspace_id AND id=NEW.id;
 IF NOT FOUND OR current_request.request_hash IS DISTINCT FROM publishing_instagram_review_request_hash(current_request) OR NOT EXISTS(SELECT 1 FROM publishing_instagram_hashtag_attempts a WHERE a.workspace_id=current_request.workspace_id AND a.review_request_id=current_request.id AND a.origin_kind='review' AND a.created_transaction_id=current_request.created_transaction_id AND a.request_digest=current_request.request_hash AND a.intent_hash=publishing_instagram_hashtag_attempt_hash(a)) THEN RAISE EXCEPTION 'Original Instagram request cannot commit without tag intent' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER publishing_instagram_request_commit_guard AFTER INSERT ON publishing_instagram_review_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publishing_instagram_request_commit_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_receipt_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM publishing_instagram_review_requests q JOIN publishing_commands c ON c.workspace_id=q.workspace_id AND c.command_key=q.request_key JOIN publishing_placement_snapshots s ON s.workspace_id=q.workspace_id AND s.instagram_review_id=NEW.id WHERE q.workspace_id=NEW.workspace_id AND q.id=NEW.request_id AND q.execution_state='complete' AND c.command_digest=q.scheduling_intent_digest AND c.response->>'placementId'=s.placement_id::text AND c.response->'revision'=to_jsonb(s.revision) AND c.response->>'digest'=s.snapshot_digest) THEN RAISE EXCEPTION 'Instagram receipt cannot commit without actual Scheduling completion' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER publishing_instagram_receipt_commit_guard AFTER INSERT ON publishing_instagram_review_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publishing_instagram_receipt_commit_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_snapshot_mutation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
  IF EXISTS(SELECT 1 FROM publishing_placement_snapshots WHERE instagram_review_id IS NOT NULL) THEN RAISE EXCEPTION 'Immutable original Instagram snapshots' USING ERRCODE='55000'; END IF;
  RETURN NULL;
 END IF;
 IF OLD.instagram_review_id IS NOT NULL OR (TG_OP='UPDATE' AND NEW.instagram_review_id IS NOT NULL) THEN RAISE EXCEPTION 'Immutable original Instagram snapshot' USING ERRCODE='55000'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_snapshot_mutation_guard BEFORE UPDATE OR DELETE ON publishing_placement_snapshots FOR EACH ROW EXECUTE FUNCTION publishing_instagram_snapshot_mutation_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_snapshot_no_truncate BEFORE TRUNCATE ON publishing_placement_snapshots FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_snapshot_mutation_guard();

--> statement-breakpoint
-- Explicit native old-protocol field boundaries preserve all prior V1/V2
-- hashes after the new nullable V3 column changes the composite row type.
CREATE OR REPLACE FUNCTION publishing_post_outcome_hash(r publishing_pilot_post_outcomes) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT CASE WHEN r.protocol='pilot_publishing_post_v3' THEN encode(digest(convert_to((jsonb_build_object('id',r.id,'workspace_id',r.workspace_id,'operation_id',r.operation_id,'phase_id',r.phase_id,'producer_version',r.producer_version,'job_fence',r.job_fence,'kind',r.kind,'reason',r.reason,'remote_id',r.remote_id,'next_offset',r.next_offset,'sealed_session',r.sealed_session,'session_key_id',r.session_key_id,'evidence_hash',r.evidence_hash,'actor_user_id',r.actor_user_id,'audit_id',r.audit_id,'protocol',r.protocol,'provider_receipt',r.provider_receipt,'instagram_public_receipt_id',r.instagram_public_receipt_id))::text,'UTF8'),'sha256'),'hex')
 WHEN r.protocol='pilot_publishing_post_v2' THEN encode(digest(convert_to((jsonb_build_object('id',r.id,'workspace_id',r.workspace_id,'operation_id',r.operation_id,'phase_id',r.phase_id,'producer_version',r.producer_version,'job_fence',r.job_fence,'kind',r.kind,'reason',r.reason,'remote_id',r.remote_id,'next_offset',r.next_offset,'sealed_session',r.sealed_session,'session_key_id',r.session_key_id,'evidence_hash',r.evidence_hash,'actor_user_id',r.actor_user_id,'audit_id',r.audit_id,'protocol',r.protocol,'provider_receipt',r.provider_receipt))::text,'UTF8'),'sha256'),'hex')
 ELSE encode(digest(convert_to(jsonb_build_object('id',r.id,'workspace_id',r.workspace_id,'operation_id',r.operation_id,'phase_id',r.phase_id,'producer_version',r.producer_version,'job_fence',r.job_fence,'kind',r.kind,'reason',r.reason,'remote_id',r.remote_id,'next_offset',r.next_offset,'sealed_session',encode(r.sealed_session,'hex'),'session_key_id',r.session_key_id,'evidence_hash',r.evidence_hash,'actor_user_id',r.actor_user_id,'audit_id',r.audit_id)::text,'UTF8'),'sha256'),'hex') END
$$;

--> statement-breakpoint
CREATE FUNCTION publishing_instagram_exact_object(v jsonb,fields text[]) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 RETURN ((SELECT count(*) FROM jsonb_object_keys(v))=cardinality(fields) AND v ?& fields) IS TRUE;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_id_array(v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 RETURN (jsonb_array_length(v)<=100 AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v) item WHERE jsonb_typeof(item)<>'string' OR item#>>'{}' !~ '^[1-9][0-9]{0,63}$') AND (SELECT count(*)=count(DISTINCT item) FROM jsonb_array_elements(v) item)) IS TRUE;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_provider_receipt_shape(result_kind text,result_reason text,v jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
 CASE result_kind
 WHEN 'prerequisites' THEN
  IF (publishing_instagram_exact_object(v,ARRAY['protocol','stage','credentialFingerprint','checkedPrerequisitesDigest','quota','observedAt']) AND v->>'protocol'='instagram_preflight_v1' AND v->>'stage' IN ('before_initialize','before_publish') AND jsonb_typeof(v->'credentialFingerprint')='string' AND v->>'credentialFingerprint' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(v->'checkedPrerequisitesDigest')='string' AND v->>'checkedPrerequisitesDigest' ~ '^[a-f0-9]{64}$' AND jsonb_typeof(v->'observedAt')='string' AND v->>'observedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' AND publishing_instagram_exact_object(v->'quota',ARRAY['usage','total','duration']) AND jsonb_typeof(v->'quota'->'usage')='number' AND jsonb_typeof(v->'quota'->'total')='number' AND v->'quota'->>'usage' ~ '^[0-9]{1,16}$' AND v->'quota'->>'total' ~ '^[1-9][0-9]{0,15}$' AND (v->'quota'->>'usage')::bigint BETWEEN 0 AND 9000000000000000 AND (v->'quota'->>'total')::bigint BETWEEN 1 AND 9000000000000000 AND (v->'quota'->>'usage')::bigint<(v->'quota'->>'total')::bigint AND v->'quota'->'duration'='86400'::jsonb) IS NOT TRUE THEN RETURN false; END IF;
  PERFORM (v->>'observedAt')::timestamptz;RETURN true;
 WHEN 'container' THEN RETURN (publishing_instagram_exact_object(v,ARRAY['protocol','containerId']) AND v->>'protocol'='instagram_container_v1' AND jsonb_typeof(v->'containerId')='string' AND v->>'containerId' ~ '^[1-9][0-9]{0,63}$') IS TRUE;
 WHEN 'container_status' THEN RETURN (publishing_instagram_exact_object(v,ARRAY['protocol','containerId','status']) AND v->>'protocol'='instagram_container_status_v1' AND jsonb_typeof(v->'containerId')='string' AND v->>'containerId' ~ '^[1-9][0-9]{0,63}$' AND v->>'status' IN ('IN_PROGRESS','FINISHED','PUBLISHED','ERROR','EXPIRED')) IS TRUE;
 WHEN 'media' THEN RETURN (publishing_instagram_exact_object(v,ARRAY['protocol','containerId','mediaId']) AND v->>'protocol'='instagram_media_v1' AND jsonb_typeof(v->'containerId')='string' AND v->>'containerId' ~ '^[1-9][0-9]{0,63}$' AND jsonb_typeof(v->'mediaId')='string' AND v->>'mediaId' ~ '^[1-9][0-9]{0,63}$') IS TRUE;
 WHEN 'public' THEN RETURN (publishing_instagram_exact_object(v,ARRAY['protocol','receiptId']) AND v->>'protocol'='instagram_public_v1' AND jsonb_typeof(v->'receiptId')='string' AND v->>'receiptId' ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$') IS TRUE;
 WHEN 'unknown' THEN
  IF result_reason='original_locator_conflict' THEN RETURN (publishing_instagram_exact_object(v,ARRAY['protocol','containerIds','mediaIds']) AND v->>'protocol'='instagram_locator_conflict_v1' AND publishing_instagram_id_array(v->'containerIds') AND publishing_instagram_id_array(v->'mediaIds') AND (jsonb_array_length(v->'containerIds')>1 OR jsonb_array_length(v->'mediaIds')>1)) IS TRUE; END IF;
  RETURN v IS NULL;
 ELSE RETURN v IS NULL;
 END CASE;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_phase_request_digest(r publishing_pilot_post_phases) RETURNS text LANGUAGE sql STABLE STRICT SET TimeZone='UTC' AS $$
 SELECT encode(digest(convert_to(jsonb_build_object('protocol',r.protocol,'operationId',o.id,'snapshotDigest',o.snapshot_digest,'instagramReviewId',o.instagram_review_id,'containerId',CASE WHEN r.kind IN ('probe','publish','verify') OR (r.kind='preflight' AND r.instagram_intent_stage='before_publish') THEN o.provider_operation_id ELSE NULL END,'mediaId',CASE WHEN r.kind='verify' THEN o.remote_id ELSE NULL END,'phaseId',r.id,'ordinal',r.ordinal,'version',r.operation_version,'fence',r.job_fence,'kind',r.kind,'actorId',r.actor_user_id,'recoveryEvidenceId',r.recovery_evidence_id,'fetchTokenHash',r.fetch_token_hash,'fetchExpiresAt',r.fetch_expires_at,'instagramIntentStage',r.instagram_intent_stage,'observedAccountRevision',r.observed_account_revision,'observedAccountSourceVersion',r.observed_account_source_version,'observedCredentialRevision',r.observed_credential_revision,'observedCredentialFingerprint',r.observed_credential_fingerprint)::text,'UTF8'),'sha256'),'hex')
 FROM publishing_pilot_post_operations o WHERE o.workspace_id=r.workspace_id AND o.id=r.operation_id AND o.protocol='pilot_publishing_post_v3' AND r.protocol=o.protocol
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_original_locator_ids(w uuid,op uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 WITH original AS (
  SELECT o.id,o.workspace_id,o.job_id FROM publishing_pilot_post_operations o WHERE o.workspace_id=w AND o.id=op AND o.protocol='pilot_publishing_post_v3'
 ), observations AS (
  SELECT o.id AS operation_id,r.kind,r.reason,r.provider_receipt AS receipt
  FROM original o JOIN publishing_pilot_post_outcomes r ON r.workspace_id=o.workspace_id AND r.operation_id=o.id JOIN publishing_pilot_post_phases p ON p.workspace_id=r.workspace_id AND p.operation_id=o.id AND p.id=r.phase_id AND p.job_fence=r.job_fence
  WHERE r.protocol='pilot_publishing_post_v3' AND p.protocol=r.protocol AND r.result_hash=publishing_post_outcome_hash(r)
  UNION ALL
  SELECT o.id,e.redacted_evidence->'outcome'->>'kind',e.redacted_evidence->'outcome'->>'reason',e.redacted_evidence->'outcome'->'providerReceipt'
  FROM original o JOIN publishing_evidence_inbox e ON e.workspace_id=o.workspace_id AND e.job_id=o.job_id JOIN publishing_pilot_post_phases p ON p.workspace_id=e.workspace_id AND p.operation_id=o.id AND p.id::text=e.redacted_evidence->>'phaseId' AND p.job_fence=e.fence
  WHERE p.protocol='pilot_publishing_post_v3' AND e.redacted_evidence->>'protocol'='pilot_publication_late_v3' AND e.redacted_evidence->>'operationId'=o.id::text AND e.redacted_evidence->>'sourceKind'=p.kind AND e.redacted_evidence->>'sourceRequestDigest'=p.request_digest AND e.evidence_digest=encode(digest(convert_to(e.redacted_evidence::text,'UTF8'),'sha256'),'hex')
 ), ids AS (
  SELECT operation_id,'container' AS family,receipt->>'containerId' AS value FROM observations WHERE kind IN ('container','container_status','media') AND publishing_instagram_provider_receipt_shape(kind,reason,receipt)
  UNION ALL SELECT operation_id,'media',receipt->>'mediaId' FROM observations WHERE kind='media' AND publishing_instagram_provider_receipt_shape(kind,reason,receipt)
  UNION ALL SELECT operation_id,'container',value#>>'{}' FROM observations CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN kind='unknown' AND reason='original_locator_conflict' AND publishing_instagram_provider_receipt_shape(kind,reason,receipt) THEN receipt->'containerIds' ELSE '[]'::jsonb END) value
  UNION ALL SELECT operation_id,'media',value#>>'{}' FROM observations CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN kind='unknown' AND reason='original_locator_conflict' AND publishing_instagram_provider_receipt_shape(kind,reason,receipt) THEN receipt->'mediaIds' ELSE '[]'::jsonb END) value
 ) SELECT jsonb_build_object('containerIds',coalesce((SELECT jsonb_agg(value ORDER BY value) FROM (SELECT DISTINCT value FROM ids WHERE family='container' AND value IS NOT NULL) originals),'[]'::jsonb),'mediaIds',coalesce((SELECT jsonb_agg(value ORDER BY value) FROM (SELECT DISTINCT value FROM ids WHERE family='media' AND value IS NOT NULL) originals),'[]'::jsonb),'marked',EXISTS(SELECT 1 FROM observations WHERE kind='unknown' AND reason='original_locator_conflict'))
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_has_operation_locator_anomaly(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT (v->'marked'='true'::jsonb OR jsonb_array_length(v->'containerIds')>1 OR jsonb_array_length(v->'mediaIds')>1) IS TRUE FROM (SELECT publishing_post_v3_original_locator_ids(w,op) AS v) original
$$;

--> statement-breakpoint
-- These hashes contain only the original media identity and the exact matched
-- original public-edge fact. No sibling ID, page digest or raw response is stored.
CREATE FUNCTION publishing_instagram_identity_fact_hash(r publishing_instagram_public_receipts) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT encode(digest(convert_to(jsonb_build_object('protocol','instagram_original_identity_v1','mediaId',r.original_media_id,'ownerId',r.original_owner_id,'mediaType',r.media_type,'mediaProductType',r.media_product_type,'requiredDisclosures',r.required_disclosures,'isAiGenerated',r.is_ai_generated)::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_original_public_fact_hash(r publishing_instagram_public_receipts) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT encode(digest(convert_to(jsonb_build_object('protocol','instagram_original_top_media_public_v1','identityFactHash',publishing_instagram_identity_fact_hash(r),'hashtagId',r.hashtag_id,'sourceEdge',r.source_edge,'matchedMediaId',r.matched_media_id)::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_instagram_public_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations;p publishing_pilot_post_phases;review publishing_instagram_review_receipts;attempt publishing_instagram_hashtag_attempts;resolution publishing_instagram_hashtag_resolutions;container_outcome publishing_pilot_post_outcomes;media_outcome publishing_pilot_post_outcomes;actual_now timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Immutable original Instagram public fact' USING ERRCODE='55000'; END IF;
 SELECT * INTO o FROM publishing_pilot_post_operations WHERE workspace_id=NEW.workspace_id AND id=NEW.operation_id;
 SELECT * INTO p FROM publishing_pilot_post_phases WHERE workspace_id=NEW.workspace_id AND operation_id=NEW.operation_id AND id=NEW.phase_id;
 IF o.id IS NULL OR p.id IS NULL OR o.protocol<>'pilot_publishing_post_v3' OR p.protocol<>o.protocol OR p.kind<>'verify' OR p.job_fence IS DISTINCT FROM NEW.job_fence OR p.request_digest IS DISTINCT FROM NEW.request_digest OR NEW.created_transaction_id IS DISTINCT FROM txid_current() OR (NEW.observed_at>=p.created_at AND NEW.observed_at<=actual_now AND NEW.observed_at<=p.created_at+interval '25 seconds') IS NOT TRUE THEN RAISE EXCEPTION 'Instagram public fact original verify provenance differs' USING ERRCODE='23514'; END IF;
 SELECT * INTO review FROM publishing_instagram_review_receipts WHERE workspace_id=NEW.workspace_id AND id=o.instagram_review_id;
 SELECT * INTO attempt FROM publishing_instagram_hashtag_attempts WHERE workspace_id=NEW.workspace_id AND id=NEW.tag_attempt_id;
 SELECT * INTO resolution FROM publishing_instagram_hashtag_resolutions WHERE workspace_id=NEW.workspace_id AND id=NEW.hashtag_resolution_id;
 SELECT * INTO container_outcome FROM publishing_pilot_post_outcomes WHERE workspace_id=NEW.workspace_id AND operation_id=o.id AND id=o.instagram_container_outcome_id;
 SELECT * INTO media_outcome FROM publishing_pilot_post_outcomes WHERE workspace_id=NEW.workspace_id AND operation_id=o.id AND id=o.instagram_media_outcome_id;
 IF review.id IS NULL OR attempt.id IS NULL OR resolution.id IS NULL OR container_outcome.id IS NULL OR media_outcome.id IS NULL OR review.id IS DISTINCT FROM NEW.review_receipt_id OR review.result_hash IS DISTINCT FROM publishing_instagram_review_receipt_hash(review) OR attempt.origin_kind<>'phase' OR attempt.operation_id IS DISTINCT FROM o.id OR attempt.phase_id IS DISTINCT FROM p.id OR attempt.job_fence IS DISTINCT FROM p.job_fence OR attempt.request_digest IS DISTINCT FROM p.request_digest OR attempt.created_transaction_id=txid_current() OR attempt.intent_hash IS DISTINCT FROM publishing_instagram_hashtag_attempt_hash(attempt) OR NOT (resolution.attempt_id=attempt.id OR (resolution.id=review.resolution_id AND attempt.known_hashtag_id=review.hashtag_id AND EXISTS(SELECT 1 FROM publishing_instagram_hashtag_attempts prior WHERE prior.workspace_id=NEW.workspace_id AND prior.id=resolution.attempt_id AND prior.bucket_id=attempt.bucket_id AND prior.approved_hashtag=attempt.approved_hashtag))) OR resolution.result_hash IS DISTINCT FROM publishing_instagram_hashtag_resolution_hash(resolution) THEN RAISE EXCEPTION 'Instagram public fact original review/tag/source proofs differ' USING ERRCODE='23514'; END IF;
 IF ROW(NEW.original_container_id,NEW.original_media_id,NEW.original_owner_id,NEW.app_id,NEW.graph_version,NEW.hashtag_id,NEW.required_disclosures,NEW.credential_fingerprint,NEW.use_manifest_hash,NEW.contract_revision) IS DISTINCT FROM ROW(o.provider_operation_id,o.remote_id,o.provider_subject,review.app_id,review.graph_version,review.hashtag_id,review.required_disclosures,p.observed_credential_fingerprint,review.use_manifest_hash,review.contract_revision) OR resolution.hashtag_id IS DISTINCT FROM review.hashtag_id OR resolution.app_id IS DISTINCT FROM review.app_id OR resolution.professional_subject IS DISTINCT FROM review.professional_subject OR resolution.graph_version IS DISTINCT FROM review.graph_version OR resolution.approved_hashtag IS DISTINCT FROM review.approved_hashtag OR attempt.approved_hashtag IS DISTINCT FROM review.approved_hashtag OR attempt.use_manifest_hash IS DISTINCT FROM review.use_manifest_hash OR attempt.credential_fingerprint IS DISTINCT FROM p.observed_credential_fingerprint THEN RAISE EXCEPTION 'Instagram public fact original locator/credential/use differs' USING ERRCODE='23514'; END IF;
 IF container_outcome.protocol<>o.protocol OR container_outcome.kind<>'container' OR container_outcome.result_hash IS DISTINCT FROM publishing_post_outcome_hash(container_outcome) OR container_outcome.provider_receipt->>'containerId' IS DISTINCT FROM o.provider_operation_id OR media_outcome.protocol<>o.protocol OR media_outcome.kind<>'media' OR media_outcome.result_hash IS DISTINCT FROM publishing_post_outcome_hash(media_outcome) OR media_outcome.remote_id IS DISTINCT FROM o.remote_id OR media_outcome.provider_receipt->>'mediaId' IS DISTINCT FROM o.remote_id OR media_outcome.provider_receipt->>'containerId' IS DISTINCT FROM o.provider_operation_id THEN RAISE EXCEPTION 'Instagram public fact exact original locator sources differ' USING ERRCODE='23514'; END IF;
 IF (NEW.matched_media_id=NEW.original_media_id AND NEW.media_type='VIDEO' AND NEW.media_product_type='REELS' AND NEW.required_disclosures=ARRAY['synthetic_media']::text[] AND NEW.is_ai_generated IS TRUE AND NEW.source_edge='ig_hashtag.top_media' AND NEW.page_ordinal BETWEEN 1 AND 3) IS NOT TRUE THEN RAISE EXCEPTION 'Instagram original public predicate is incomplete' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM identity_audit_events x WHERE x.workspace_id=NEW.workspace_id AND x.id=NEW.audit_id AND x.actor_kind='system' AND x.actor_user_id IS NULL AND x.action='publishing.instagram.public_observed' AND x.target_type='instagram_public_receipt' AND x.target_id=NEW.id::text AND x.metadata='{}'::jsonb;
 IF NOT FOUND THEN RAISE EXCEPTION 'Instagram public fact actual original audit differs' USING ERRCODE='23514'; END IF;
 -- An already-in-flight original observation may be retained after fence/owner/
 -- vault loss. Fresh recover/outcome/terminal authorization is a separate gate.
 NEW.identity_fact_hash:=publishing_instagram_identity_fact_hash(NEW);
 NEW.original_public_fact_hash:=publishing_instagram_original_public_fact_hash(NEW);
 NEW.result_hash:=publishing_instagram_public_receipt_hash(NEW);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_public_receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON publishing_instagram_public_receipts FOR EACH ROW EXECUTE FUNCTION publishing_instagram_public_receipt_guard();
--> statement-breakpoint
CREATE TRIGGER publishing_instagram_public_receipt_no_truncate BEFORE TRUNCATE ON publishing_instagram_public_receipts FOR EACH STATEMENT EXECUTE FUNCTION publishing_instagram_reject_mutation();

--> statement-breakpoint
-- External, unregistered V3 helpers. Registered25 bodies are dispatched by the
-- separate mechanical renderer; their original arms/hashes remain unchanged.
CREATE FUNCTION publishing_post_v3_has_workspace_locator_anomaly(w uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM publishing_pilot_post_operations o WHERE o.workspace_id=w AND o.protocol='pilot_publishing_post_v3' AND publishing_post_v3_has_operation_locator_anomaly(w,o.id))
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_assert_admission(w uuid,a uuid,jid uuid,pid uuid,rev integer,d text,aid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT (NOT publishing_post_has_cardinality_anomaly(w) AND NOT publishing_post_v3_has_workspace_locator_anomaly(w) AND EXISTS(
 SELECT 1 FROM publishing_jobs j
 JOIN publishing_placements p ON p.workspace_id=j.workspace_id AND p.id=j.placement_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=rev
 JOIN publishing_reviews r ON r.workspace_id=s.workspace_id AND r.placement_id=s.placement_id AND r.revision=s.revision AND r.approved_digest=s.snapshot_digest
 JOIN publishing_instagram_review_receipts ir ON ir.workspace_id=s.workspace_id AND ir.id=s.instagram_review_id
 JOIN publishing_instagram_review_requests iq ON iq.workspace_id=ir.workspace_id AND iq.id=ir.request_id
 JOIN publishing_accounts ac ON ac.workspace_id=s.workspace_id AND ac.id=s.account_id
 JOIN publishing_credential_vault v ON v.workspace_id=ac.workspace_id AND v.id=ac.credential_id
 JOIN creative_instagram_copy_retentions t ON t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision AND t.media_id=s.media_id
 JOIN identity_audit_events x ON x.workspace_id=j.workspace_id AND x.id=aid
 JOIN identity_memberships m ON m.workspace_id=j.workspace_id AND m.user_id=a
 WHERE j.workspace_id=w AND j.id=jid AND p.id=pid AND s.review_author_user_id=a AND r.reviewer_id=a AND j.initiator_user_id=a
 AND p.current_revision=rev AND p.approved_digest=d AND p.state='scheduled' AND j.snapshot_digest=d AND s.snapshot_digest=d AND j.placement_revision=rev
 AND j.job_kind='publish' AND j.status='ready' AND j.fence=0 AND j.attempts=0 AND j.effect_started_at IS NULL AND j.lease_until IS NULL
 AND j.not_before=s.scheduled_at AND j.execution_deadline=s.scheduled_at+interval '15 minutes' AND NOT p.automation_requested
 AND iq.execution_state='complete' AND iq.request_hash=publishing_instagram_review_request_hash(iq) AND ir.actor_user_id=a AND ir.result_hash=publishing_instagram_review_receipt_hash(ir) AND ir.expires_at>clock_timestamp()
 AND ir.account_id=ac.id AND ir.account_revision=ac.revision AND ir.account_source_version=s.account_source_version AND ir.credential_id=v.id AND ir.credential_revision=v.revision AND ir.credential_fingerprint=encode(digest(v.sealed_payload,'sha256'),'hex')
 AND ir.professional_subject=ac.provider_subject AND ir.result_hash=publishing_instagram_snapshot_context(s.provider_options)->>'reviewReceiptDigest'
 AND iq.material_canonical::jsonb=publishing_instagram_snapshot_material(s)
 AND s.mode='instagram_reels' AND s.audience='public' AND s.asset_version IS NOT NULL AND s.account_source_version IS NOT NULL
 AND ac.provider='instagram' AND ac.status='connected' AND ac.mode_capabilities->>'instagram_reels'='true'
 AND ac.granted_scopes @> ARRAY['instagram_basic','instagram_content_publish','pages_show_list','pages_read_engagement']::text[] AND ac.granted_scopes && ARRAY['ads_read','ads_management']::text[]
 AND v.purpose='publishing' AND v.provider='instagram' AND v.subject_ref=ac.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds'
 AND t.released_at IS NULL AND t.media_version::text=s.asset_version AND t.object_version=s.immutable_object_version AND t.checksum_sha256=s.media_sha256 AND t.byte_size=s.media_bytes AND t.content_type='video/mp4'
 AND t.derived_approval_id=s.execution_approval_id AND t.derived_approval_id=ir.derived_approval_id AND t.technical_receipt_id=ir.technical_receipt_id AND t.technical_digest=ir.technical_digest AND t.snapshot_digest=s.snapshot_digest
 AND x.actor_user_id=a AND x.actor_kind='user' AND x.action='publishing.post.confirmed' AND x.target_type='publication_job' AND x.target_id=jid::text AND x.metadata=jsonb_build_object('revision',rev)
 )) IS TRUE
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_assert_bound(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(
 SELECT 1 FROM publishing_pilot_post_operations o
 JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id AND j.placement_id=o.placement_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision AND s.snapshot_digest=o.snapshot_digest
 JOIN publishing_reviews v ON v.workspace_id=s.workspace_id AND v.placement_id=s.placement_id AND v.revision=s.revision AND v.approved_digest=s.snapshot_digest
 JOIN publishing_instagram_review_receipts ir ON ir.workspace_id=s.workspace_id AND ir.id=s.instagram_review_id
 JOIN publishing_instagram_review_requests iq ON iq.workspace_id=ir.workspace_id AND iq.id=ir.request_id
 JOIN billing_pilot_reservations r ON r.workspace_id=o.workspace_id AND r.id=o.reservation_id AND r.grant_id=o.grant_id AND r.producer='publishing'
 JOIN billing_pilot_reservation_lines l ON l.workspace_id=o.workspace_id AND l.reservation_id=r.id AND l.meter='publishing.posts' AND l.requested=1
 JOIN billing_pilot_grants g ON g.workspace_id=o.workspace_id AND g.id=o.grant_id
 JOIN identity_audit_events a ON a.workspace_id=o.workspace_id AND a.id=o.audit_id
 WHERE o.workspace_id=w AND o.id=op AND o.protocol='pilot_publishing_post_v3' AND o.provider='instagram'
 AND v.reviewer_id=o.initiator_user_id AND j.initiator_user_id=o.initiator_user_id AND j.placement_revision=o.placement_revision AND j.snapshot_digest=o.snapshot_digest
 AND r.operation_id=o.id AND r.job_or_resource_id=o.job_id::text AND r.idempotency_key=o.job_id::text AND r.intent_hash=o.intent_hash AND r.policy_hash=o.policy_hash AND g.policy_hash=o.policy_hash
 AND r.intent_json=jsonb_build_object('protocol','pilot_publishing_post_v3','workspaceId',w::text,'actorId',o.initiator_user_id::text,'operationId',op::text,'jobId',o.job_id::text,'placementId',o.placement_id::text,'revision',o.placement_revision,'snapshotDigest',o.snapshot_digest,'auditId',o.audit_id::text)
 AND a.actor_user_id=o.initiator_user_id AND a.actor_kind='user' AND a.action='publishing.post.confirmed' AND a.target_type='publication_job' AND a.target_id=o.job_id::text AND a.metadata=jsonb_build_object('revision',o.placement_revision)
 AND ir.id=o.instagram_review_id AND ir.account_id=o.account_id AND ir.account_revision=o.account_revision AND ir.credential_id=o.credential_id AND ir.professional_subject=o.provider_subject AND ir.actor_user_id=o.initiator_user_id
 AND ir.result_hash=publishing_instagram_review_receipt_hash(ir) AND ir.result_hash=publishing_instagram_snapshot_context(s.provider_options)->>'reviewReceiptDigest'
 AND iq.request_hash=publishing_instagram_review_request_hash(iq) AND iq.execution_state='complete' AND iq.material_canonical::jsonb=publishing_instagram_snapshot_material(s)
 AND s.account_id=o.account_id AND s.mode='instagram_reels' AND s.audience='public'
 )
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_current_network_authority(o publishing_pilot_post_operations,p publishing_pilot_post_phases,content_write boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(
 SELECT 1 FROM publishing_accounts a
 JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=o.credential_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=a.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision
 WHERE a.workspace_id=o.workspace_id AND a.id=o.account_id AND a.provider='instagram' AND a.status='connected' AND a.provider_subject=o.provider_subject AND a.credential_id=o.credential_id
 AND a.revision=p.observed_account_revision
 -- The current opaque source version is produced by the private current-source
 -- inspector and hash-bound to this phase. Original Planning source_version is
 -- intentionally NOT used as the current read-only version after refresh.
 AND v.provider='instagram' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds' AND v.revision=p.observed_credential_revision AND encode(digest(v.sealed_payload,'sha256'),'hex')=p.observed_credential_fingerprint
 AND a.granted_scopes @> ARRAY['instagram_basic','instagram_content_publish','pages_show_list','pages_read_engagement']::text[] AND a.granted_scopes && ARRAY['ads_read','ads_management']::text[]
 -- Content retains the originally confirmed account and User credential tuple.
 -- The five-minute review TTL was consumed at confirmation; only the original
 -- User-token expiry remains a current content prerequisite. Read-only phases
 -- may instead use a genuine currently valid in-place refreshed credential.
 AND (NOT content_write OR (a.mode_capabilities->>'instagram_reels'='true' AND o.observer_user_id IS NULL AND p.actor_user_id=o.initiator_user_id AND a.revision=o.account_revision AND p.observed_account_source_version=s.account_source_version AND EXISTS(
 SELECT 1 FROM publishing_instagram_review_receipts ir WHERE ir.workspace_id=o.workspace_id AND ir.id=o.instagram_review_id AND ir.credential_id=o.credential_id AND ir.credential_revision=p.observed_credential_revision AND ir.credential_fingerprint=p.observed_credential_fingerprint AND ir.user_expires_at>clock_timestamp()
 ) AND EXISTS(
 SELECT 1 FROM publishing_placements pl JOIN publishing_jobs j ON j.workspace_id=pl.workspace_id AND j.id=o.job_id
 JOIN billing_pilot_grants g ON g.workspace_id=pl.workspace_id AND g.id=o.grant_id
 JOIN planning_campaigns c ON c.workspace_id=pl.workspace_id AND c.id=s.campaign_id AND c.version=s.campaign_version AND c.review_brief_id=s.campaign_brief_id AND c.state='approved' AND c.archived_at IS NULL
 JOIN planning_campaign_accounts ca ON ca.workspace_id=c.workspace_id AND ca.campaign_id=c.id AND ca.account_id=a.id AND ca.kind='organic' AND ca.source_version=s.account_source_version
 JOIN creative_instagram_copy_retentions t ON t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision AND t.media_id=s.media_id
 WHERE pl.workspace_id=o.workspace_id AND pl.id=o.placement_id AND pl.current_revision=o.placement_revision AND pl.approved_digest=o.snapshot_digest AND pl.state IN ('scheduled','dispatching','processing','outcome_unknown') AND NOT pl.automation_requested AND s.scheduled_at<=clock_timestamp() AND j.execution_deadline>clock_timestamp() AND j.reason IS DISTINCT FROM 'read_only_recheck' AND j.reason IS DISTINCT FROM 'read_only_recheck_complete'
 AND g.state='active' AND g.policy_hash=o.policy_hash AND t.released_at IS NULL AND t.snapshot_digest=s.snapshot_digest AND t.derived_approval_id=s.execution_approval_id AND t.media_version::text=s.asset_version AND t.object_version=s.immutable_object_version AND t.checksum_sha256=s.media_sha256 AND t.byte_size=s.media_bytes AND t.content_type='video/mp4'
 )))
 )
$$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_check_phase(n publishing_pilot_post_phases) RETURNS publishing_pilot_post_phases LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations;j publishing_jobs;previous publishing_pilot_post_outcomes;last_ordinal integer;first_content timestamptz;now_after_lock timestamptz;source publishing_pilot_post_phases;e publishing_evidence_inbox;
BEGIN
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=n.workspace_id AND id=n.operation_id FOR UPDATE;
 SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=o.workspace_id AND id=o.job_id FOR UPDATE;
 now_after_lock:=clock_timestamp();
 SELECT coalesce(max(ordinal),0) INTO last_ordinal FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id;
 IF (n.protocol=o.protocol AND o.protocol='pilot_publishing_post_v3' AND publishing_post_v3_assert_bound(o.workspace_id,o.id) AND o.final_outcome_id IS NULL AND n.ordinal=last_ordinal+1 AND n.operation_version=o.version+1 AND j.status='leased' AND j.fence=n.job_fence AND j.lease_until>now_after_lock AND j.effect_started_at IS NOT NULL AND n.start_offset=0 AND n.created_at BETWEEN now_after_lock-interval '25 seconds' AND now_after_lock+interval '1 second') IS NOT TRUE THEN RAISE EXCEPTION 'Unfenced original Instagram phase' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_memberships m JOIN identity_workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=o.workspace_id AND m.user_id=n.actor_user_id AND (n.actor_user_id=o.initiator_user_id OR (n.kind IN ('probe','verify','recover') AND n.actor_user_id=o.observer_user_id AND w.owner_user_id=n.actor_user_id))) THEN RAISE EXCEPTION 'Current original Instagram phase actor unavailable' USING ERRCODE='23514'; END IF;
 IF n.kind<>'recover' AND NOT publishing_post_v3_current_network_authority(o,n,n.kind IN ('preflight','initialize','publish')) THEN RAISE EXCEPTION 'Current original Instagram network authority unavailable' USING ERRCODE='23514'; END IF;
 IF n.kind IN ('preflight','initialize','publish') AND (publishing_post_has_cardinality_anomaly(o.workspace_id) OR publishing_post_v3_has_workspace_locator_anomaly(o.workspace_id)) THEN RAISE EXCEPTION 'Known original locator anomaly blocks new content' USING ERRCODE='23514'; END IF;
 SELECT min(created_at) INTO first_content FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='initialize';
 IF n.kind='preflight' THEN
  IF (SELECT count(*) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='preflight' AND instagram_intent_stage=n.instagram_intent_stage)>=3 THEN RAISE EXCEPTION 'Original Instagram preflight bound exhausted' USING ERRCODE='23514'; END IF;
  IF (n.instagram_intent_stage='before_initialize' AND (first_content IS NOT NULL OR o.provider_operation_id IS NOT NULL OR o.remote_id IS NOT NULL)) OR (n.instagram_intent_stage='before_publish' AND (o.provider_operation_id IS NULL OR o.remote_id IS NOT NULL OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases p LEFT JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id WHERE p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.kind='publish' AND (r.id IS NULL OR r.kind<>'nonsubmitted')))) THEN RAISE EXCEPTION 'Original Instagram preflight stage changed' USING ERRCODE='23514'; END IF;
 ELSIF n.kind='initialize' THEN
  IF first_content IS NOT NULL OR o.provider_operation_id IS NOT NULL OR o.remote_id IS NOT NULL OR o.instagram_container_outcome_id IS NOT NULL OR o.instagram_media_outcome_id IS NOT NULL THEN RAISE EXCEPTION 'Never replay original Instagram initialize' USING ERRCODE='23514'; END IF;
 ELSIF n.kind='probe' THEN
  IF o.provider_operation_id IS NULL OR o.remote_id IS NOT NULL OR first_content IS NULL OR first_content>now_after_lock OR now_after_lock>=first_content+interval '5 minutes' OR (SELECT count(*) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='probe')>=5 OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='probe' AND created_at>now_after_lock-interval '60 seconds') THEN RAISE EXCEPTION 'Bounded original Instagram container lookup unavailable' USING ERRCODE='23514'; END IF;
 ELSIF n.kind='publish' THEN
  IF o.provider_operation_id IS NULL OR o.remote_id IS NOT NULL OR (SELECT count(*) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='publish')>=3 OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases p LEFT JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.phase_id=p.id WHERE p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.kind='publish' AND (r.id IS NULL OR r.kind<>'nonsubmitted')) OR first_content IS NULL OR first_content>now_after_lock OR now_after_lock>=first_content+interval '5 minutes' OR NOT EXISTS(SELECT 1 FROM (SELECT r.provider_receipt,r.created_at FROM publishing_pilot_post_phases p JOIN publishing_pilot_post_outcomes r ON r.workspace_id=p.workspace_id AND r.operation_id=p.operation_id AND r.phase_id=p.id AND r.protocol=p.protocol AND r.result_hash=publishing_post_outcome_hash(r) WHERE p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.protocol=o.protocol AND p.kind='probe' AND p.created_at>=first_content AND r.kind='container_status' AND r.provider_receipt->>'containerId'=o.provider_operation_id ORDER BY p.ordinal DESC LIMIT 1) latest_status WHERE latest_status.created_at<=now_after_lock AND latest_status.provider_receipt->>'status'='FINISHED') THEN RAISE EXCEPTION 'Publish needs exact original FINISHED and no possible prior publish' USING ERRCODE='23514'; END IF;
 ELSIF n.kind='verify' THEN
  IF o.provider_operation_id IS NULL OR o.remote_id IS NULL OR o.instagram_container_outcome_id IS NULL OR o.instagram_media_outcome_id IS NULL THEN RAISE EXCEPTION 'Verify needs both original accepted locators' USING ERRCODE='23514'; END IF;
 ELSIF n.kind='recover' THEN
  SELECT * INTO e FROM publishing_evidence_inbox WHERE workspace_id=o.workspace_id AND job_id=o.job_id AND id=n.recovery_evidence_id;
  SELECT * INTO source FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND id::text=e.redacted_evidence->>'phaseId';
  IF e.id IS NULL OR source.id IS NULL OR source.protocol<>o.protocol OR e.fence<>source.job_fence OR e.fence>=n.job_fence OR e.redacted_evidence->>'protocol'<>'pilot_publication_late_v3' OR e.redacted_evidence->>'operationId'<>o.id::text OR e.redacted_evidence->>'sourceKind'<>source.kind OR e.redacted_evidence->>'sourceRequestDigest'<>source.request_digest OR e.evidence_digest<>encode(digest(convert_to(e.redacted_evidence::text,'UTF8'),'sha256'),'hex') OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE recovery_evidence_id=e.id) OR NOT ((source.kind='initialize' AND e.redacted_evidence->'outcome'->>'kind'='container' AND o.provider_operation_id IS NULL AND o.remote_id IS NULL) OR (source.kind='publish' AND e.redacted_evidence->'outcome'->>'kind'='media' AND o.remote_id IS NULL AND e.redacted_evidence->'outcome'->'providerReceipt'->>'containerId'=o.provider_operation_id) OR (source.kind='verify' AND e.redacted_evidence->'outcome'->>'kind' IN ('public','unknown'))) THEN RAISE EXCEPTION 'Exact original Instagram late source unavailable' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'Unknown Instagram phase' USING ERRCODE='23514'; END IF;
 IF n.kind IN ('initialize','publish') THEN
  SELECT r.* INTO previous FROM publishing_pilot_post_outcomes r JOIN publishing_pilot_post_phases p ON p.workspace_id=r.workspace_id AND p.id=r.phase_id WHERE p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.id=o.current_phase_id AND p.kind='preflight' AND p.instagram_intent_stage=(CASE WHEN n.kind='initialize' THEN 'before_initialize' ELSE 'before_publish' END) AND r.kind='prerequisites' AND r.result_hash=publishing_post_outcome_hash(r) AND p.observed_account_revision=n.observed_account_revision AND p.observed_account_source_version=n.observed_account_source_version AND p.observed_credential_revision=n.observed_credential_revision AND p.observed_credential_fingerprint=n.observed_credential_fingerprint;
  IF previous.id IS NULL OR previous.created_at>now_after_lock OR previous.created_at<=now_after_lock-interval '60 seconds' OR (previous.provider_receipt->>'observedAt')::timestamptz>now_after_lock OR (previous.provider_receipt->>'observedAt')::timestamptz<=now_after_lock-interval '60 seconds' OR previous.provider_receipt->>'credentialFingerprint' IS DISTINCT FROM n.observed_credential_fingerprint THEN RAISE EXCEPTION 'Content needs fresh exact original Instagram prerequisites' USING ERRCODE='23514'; END IF;
 END IF;
 -- Preserve the original 12-observation/first-dispatch 24h budget. Manual
 -- rechecks grant at most THREE TOTAL extra observations, all inside the hour
 -- anchored by the FIRST genuine recheck audit; neither counter is reset.
 IF n.kind IN ('probe','verify') AND NOT (
  (o.observer_user_id IS NULL AND coalesce(j.reason,'') NOT IN ('read_only_recheck','read_only_recheck_complete')
   AND (SELECT count(*) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind IN ('probe','verify'))<12
   AND coalesce((SELECT min(created_at) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id),n.created_at)<=now_after_lock
   AND now_after_lock<coalesce((SELECT min(created_at) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id),n.created_at)+interval '24 hours')
  OR EXISTS(
   SELECT 1 FROM (
    SELECT count(*) AS total,min(created_at) AS first_at FROM identity_audit_events
    WHERE workspace_id=o.workspace_id AND action='publishing.post.rechecked' AND target_type='publication_operation' AND target_id=o.id::text
   ) manual WHERE manual.total BETWEEN 1 AND 3 AND manual.first_at<=now_after_lock AND manual.first_at>now_after_lock-interval '1 hour'
    AND (SELECT count(*) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind IN ('probe','verify') AND created_at>=manual.first_at)<manual.total
  )
 ) THEN RAISE EXCEPTION 'Original Instagram lookup window exhausted' USING ERRCODE='23514'; END IF;
 n.request_digest:=publishing_post_v3_phase_request_digest(n);RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_phase_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.protocol<>'pilot_publishing_post_v3' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM publishing_pilot_post_operations o WHERE o.workspace_id=NEW.workspace_id AND o.id=NEW.operation_id AND o.protocol=NEW.protocol AND o.current_phase_id=NEW.id AND o.version=NEW.operation_version AND o.state='dispatched') OR NEW.request_digest IS DISTINCT FROM publishing_post_v3_phase_request_digest(NEW) THEN RAISE EXCEPTION 'Original Instagram phase cannot commit without durable dispatch' USING ERRCODE='23514'; END IF;
 IF NEW.kind IN ('preflight','verify') AND NOT EXISTS(SELECT 1 FROM publishing_instagram_hashtag_attempts a WHERE a.workspace_id=NEW.workspace_id AND a.operation_id=NEW.operation_id AND a.phase_id=NEW.id AND a.origin_kind='phase' AND a.job_fence=NEW.job_fence AND a.request_digest=NEW.request_digest AND a.created_transaction_id=txid_current() AND a.intent_hash=publishing_instagram_hashtag_attempt_hash(a)) THEN RAISE EXCEPTION 'Original Instagram GET cannot commit without durable global tag intent' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER publishing_post_v3_phase_commit_guard AFTER INSERT ON publishing_pilot_post_phases DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION publishing_post_v3_phase_commit_guard();
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_check_outcome(n publishing_pilot_post_outcomes) RETURNS publishing_pilot_post_outcomes LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations;j publishing_jobs;p publishing_pilot_post_phases;source publishing_pilot_post_phases;known jsonb;receipt publishing_instagram_public_receipts;actual_now timestamptz;
BEGIN
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=n.workspace_id AND id=n.operation_id FOR UPDATE;
 SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=o.workspace_id AND id=o.job_id FOR UPDATE;
 actual_now:=clock_timestamp();
 IF (n.protocol=o.protocol AND o.protocol='pilot_publishing_post_v3' AND o.final_outcome_id IS NULL AND n.producer_version=o.version+1 AND publishing_post_v3_assert_bound(o.workspace_id,o.id)) IS NOT TRUE THEN RAISE EXCEPTION 'Original Instagram outcome binding/version differs' USING ERRCODE='23514'; END IF;
 IF n.kind IN ('cancelled','unsent') THEN
  IF (o.provider_operation_id IS NULL AND o.remote_id IS NULL AND o.instagram_container_outcome_id IS NULL AND o.instagram_media_outcome_id IS NULL AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind IN ('initialize','publish')) AND n.phase_id IS NULL AND n.job_fence=j.fence AND j.status='complete' AND j.lease_until IS NULL AND ((n.kind='cancelled' AND n.reason='cancelled_before_content' AND j.reason IN ('cancelled_by_member','rescheduled_before_content') AND EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=n.actor_user_id)) OR (n.kind='unsent' AND n.actor_user_id IS NULL AND j.reason=n.reason AND ((n.reason='authority_revoked' AND NOT EXISTS(SELECT 1 FROM identity_memberships WHERE workspace_id=o.workspace_id AND user_id=o.initiator_user_id)) OR (n.reason='grant_revoked' AND EXISTS(SELECT 1 FROM billing_pilot_grants WHERE workspace_id=o.workspace_id AND id=o.grant_id AND state='revoked')) OR (n.reason='schedule_overdue' AND j.execution_deadline<=actual_now))))) IS NOT TRUE THEN RAISE EXCEPTION 'Instagram cleanup cannot clear possible original content' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=n.workspace_id AND operation_id=o.id AND id=n.phase_id;
  IF (o.current_phase_id=n.phase_id AND o.state='dispatched' AND p.protocol=o.protocol AND p.operation_version=o.version AND p.job_fence=n.job_fence AND j.fence=n.job_fence AND j.status='leased' AND j.lease_until>actual_now AND n.actor_user_id IS NULL AND ((p.kind='preflight' AND n.kind IN ('prerequisites','unknown','nonsubmitted')) OR (p.kind='initialize' AND n.kind IN ('container','unknown','nonsubmitted')) OR (p.kind='probe' AND n.kind IN ('container_status','unknown','nonsubmitted')) OR (p.kind='publish' AND n.kind IN ('media','unknown','nonsubmitted')) OR (p.kind='verify' AND n.kind IN ('public','unknown','nonsubmitted')) OR (p.kind='recover' AND (n.kind IN ('container','media','public') OR (n.kind='unknown' AND n.reason='original_locator_conflict'))))) IS NOT TRUE THEN RAISE EXCEPTION 'Instagram exact phase/outcome matrix differs' USING ERRCODE='23514'; END IF;
  source:=p;
  IF p.kind='recover' THEN
   SELECT e.redacted_evidence->'outcome' INTO known FROM publishing_evidence_inbox e WHERE e.workspace_id=o.workspace_id AND e.id=p.recovery_evidence_id;
   SELECT q.* INTO STRICT source FROM publishing_pilot_post_phases q JOIN publishing_evidence_inbox e ON e.workspace_id=q.workspace_id AND q.id::text=e.redacted_evidence->>'phaseId' AND q.operation_id=o.id WHERE e.id=p.recovery_evidence_id AND e.workspace_id=o.workspace_id;
   IF known->>'kind' IS DISTINCT FROM n.kind OR known->>'reason' IS DISTINCT FROM n.reason OR known->'providerReceipt' IS DISTINCT FROM n.provider_receipt OR known->>'remoteId' IS DISTINCT FROM n.remote_id OR known->>'evidenceHash' IS DISTINCT FROM n.evidence_hash OR known->>'publicReceiptId' IS DISTINCT FROM n.instagram_public_receipt_id::text THEN RAISE EXCEPTION 'Immutable late Instagram outcome changed' USING ERRCODE='23514'; END IF;
  END IF;
  IF n.kind='prerequisites' THEN
   IF (n.provider_receipt->>'stage'=p.instagram_intent_stage AND n.provider_receipt->>'credentialFingerprint'=p.observed_credential_fingerprint AND (n.provider_receipt->>'observedAt')::timestamptz BETWEEN p.created_at AND least(actual_now,p.created_at+interval '25 seconds')) IS NOT TRUE THEN RAISE EXCEPTION 'Original Instagram preflight receipt differs' USING ERRCODE='23514'; END IF;
  ELSIF n.kind='container' THEN
   IF source.kind<>'initialize' OR o.provider_operation_id IS NOT NULL OR o.remote_id IS NOT NULL OR o.instagram_container_outcome_id IS NOT NULL THEN RAISE EXCEPTION 'Original Instagram container locator already fixed' USING ERRCODE='23514'; END IF;
  ELSIF n.kind='container_status' THEN
   IF source.kind<>'probe' OR n.provider_receipt->>'containerId' IS DISTINCT FROM o.provider_operation_id THEN RAISE EXCEPTION 'Original Instagram container status differs' USING ERRCODE='23514'; END IF;
  ELSIF n.kind='media' THEN
   IF source.kind<>'publish' OR o.remote_id IS NOT NULL OR o.instagram_media_outcome_id IS NOT NULL OR n.provider_receipt->>'containerId' IS DISTINCT FROM o.provider_operation_id OR n.remote_id IS DISTINCT FROM n.provider_receipt->>'mediaId' THEN RAISE EXCEPTION 'Original Instagram accepted media differs' USING ERRCODE='23514'; END IF;
  ELSIF n.kind='public' THEN
   SELECT * INTO receipt FROM publishing_instagram_public_receipts WHERE workspace_id=o.workspace_id AND id=n.instagram_public_receipt_id;
   IF receipt.id IS NULL OR source.kind<>'verify' OR receipt.operation_id IS DISTINCT FROM o.id OR receipt.phase_id IS DISTINCT FROM source.id OR receipt.job_fence IS DISTINCT FROM source.job_fence OR receipt.request_digest IS DISTINCT FROM source.request_digest OR receipt.original_container_id IS DISTINCT FROM o.provider_operation_id OR receipt.original_media_id IS DISTINCT FROM o.remote_id OR receipt.original_owner_id IS DISTINCT FROM o.provider_subject OR n.remote_id IS DISTINCT FROM o.remote_id OR receipt.result_hash IS DISTINCT FROM n.evidence_hash OR receipt.result_hash IS DISTINCT FROM publishing_instagram_public_receipt_hash(receipt) OR publishing_post_v3_has_operation_locator_anomaly(o.workspace_id,o.id) THEN RAISE EXCEPTION 'Original positive TopMedia receipt is not exact' USING ERRCODE='23514'; END IF;
  ELSIF n.kind='unknown' AND n.reason='original_locator_conflict' THEN
   IF source.kind<>'verify' OR (NOT publishing_post_v3_has_operation_locator_anomaly(o.workspace_id,o.id) AND jsonb_array_length(n.provider_receipt->'containerIds')<=1 AND jsonb_array_length(n.provider_receipt->'mediaIds')<=1) THEN RAISE EXCEPTION 'Original locator conflict cannot discard known IDs' USING ERRCODE='23514'; END IF;
  ELSIF n.kind='nonsubmitted' AND source.kind='initialize' THEN
   IF o.provider_operation_id IS NOT NULL OR o.remote_id IS NOT NULL OR (SELECT count(*) FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='initialize')<>1 OR EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND kind='publish') THEN RAISE EXCEPTION 'No-start initialize cannot clear another possible original send' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM identity_audit_events a WHERE a.workspace_id=n.workspace_id AND a.id=n.audit_id AND a.action='publishing.post.observed' AND a.target_type='publication_outcome' AND a.target_id=n.id::text AND a.metadata=jsonb_build_object('kind',n.kind) AND a.actor_user_id IS NOT DISTINCT FROM n.actor_user_id AND a.actor_kind=(CASE WHEN n.actor_user_id IS NULL THEN 'system' ELSE 'user' END)) THEN RAISE EXCEPTION 'Actual Instagram outcome audit missing' USING ERRCODE='23514'; END IF;
 n.result_hash:=publishing_post_outcome_hash(n);RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_check_operation(n publishing_pilot_post_operations,old_row publishing_pilot_post_operations,action text) RETURNS publishing_pilot_post_operations LANGUAGE plpgsql AS $$
DECLARE r publishing_pilot_post_outcomes;p publishing_pilot_post_phases;terminal boolean;expected_state text;
BEGIN
 IF action='DELETE' THEN RAISE EXCEPTION 'Permanent original Instagram operation' USING ERRCODE='23514'; END IF;
 IF action='INSERT' THEN
  IF (n.protocol='pilot_publishing_post_v3' AND n.provider='instagram' AND n.version=1 AND n.state='ready' AND n.current_phase_id IS NULL AND n.final_outcome_id IS NULL AND n.remote_id IS NULL AND n.provider_operation_id IS NULL AND n.sealed_session IS NULL AND n.session_key_id IS NULL AND n.next_offset=0 AND n.observer_user_id IS NULL AND n.creator_receipt_id IS NULL AND n.instagram_container_outcome_id IS NULL AND n.instagram_media_outcome_id IS NULL AND n.creation_transaction_id=txid_current() AND publishing_post_v3_assert_admission(n.workspace_id,n.initiator_user_id,n.job_id,n.placement_id,n.placement_revision,n.snapshot_digest,n.audit_id) AND EXISTS(SELECT 1 FROM publishing_accounts a JOIN publishing_placement_snapshots s ON s.workspace_id=a.workspace_id AND s.placement_id=n.placement_id AND s.revision=n.placement_revision WHERE a.workspace_id=n.workspace_id AND a.id=n.account_id AND a.provider='instagram' AND a.revision=n.account_revision AND a.provider_subject=n.provider_subject AND a.credential_id=n.credential_id AND s.instagram_review_id=n.instagram_review_id)) IS NOT TRUE THEN RAISE EXCEPTION 'Invalid original Instagram admission' USING ERRCODE='23514'; END IF;
  RETURN n;
 END IF;
 IF (to_jsonb(n)-ARRAY['version','state','current_phase_id','final_outcome_id','remote_id','observer_user_id','provider_operation_id','instagram_container_outcome_id','instagram_media_outcome_id','updated_at']) IS DISTINCT FROM (to_jsonb(old_row)-ARRAY['version','state','current_phase_id','final_outcome_id','remote_id','observer_user_id','provider_operation_id','instagram_container_outcome_id','instagram_media_outcome_id','updated_at']) OR old_row.final_outcome_id IS NOT NULL OR n.version<>old_row.version+1 THEN RAISE EXCEPTION 'Immutable original Instagram binding/version' USING ERRCODE='23514'; END IF;
 IF n.observer_user_id IS DISTINCT FROM old_row.observer_user_id THEN
  IF n.observer_user_id IS NULL OR (to_jsonb(n)-ARRAY['version','observer_user_id','updated_at']) IS DISTINCT FROM (to_jsonb(old_row)-ARRAY['version','observer_user_id','updated_at']) OR NOT EXISTS(SELECT 1 FROM identity_workspaces w JOIN identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id JOIN identity_audit_events a ON a.workspace_id=w.id AND a.actor_user_id=w.owner_user_id AND a.action='publishing.post.adopted' AND a.target_type='publication_operation' AND a.target_id=n.id::text AND a.metadata='{}'::jsonb WHERE w.id=n.workspace_id AND w.owner_user_id=n.observer_user_id) THEN RAISE EXCEPTION 'Invalid observe-only original Instagram adoption' USING ERRCODE='23514'; END IF;
  RETURN n;
 END IF;
 IF n.current_phase_id IS DISTINCT FROM old_row.current_phase_id THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=n.workspace_id AND operation_id=n.id AND id=n.current_phase_id;
  IF p.protocol<>n.protocol OR p.operation_version<>n.version OR n.state<>'dispatched' OR n.final_outcome_id IS NOT NULL OR (to_jsonb(n)-ARRAY['version','state','current_phase_id','updated_at']) IS DISTINCT FROM (to_jsonb(old_row)-ARRAY['version','state','current_phase_id','updated_at']) THEN RAISE EXCEPTION 'Invalid durable Instagram dispatch transition' USING ERRCODE='23514'; END IF;
  RETURN n;
 END IF;
 SELECT * INTO STRICT r FROM publishing_pilot_post_outcomes WHERE workspace_id=n.workspace_id AND operation_id=n.id AND producer_version=n.version;
 IF r.protocol<>n.protocol OR (r.kind NOT IN ('cancelled','unsent') AND r.phase_id IS DISTINCT FROM old_row.current_phase_id) OR r.result_hash IS DISTINCT FROM publishing_post_outcome_hash(r) THEN RAISE EXCEPTION 'Original Instagram outcome phase changed' USING ERRCODE='23514'; END IF;
 terminal:=r.kind IN ('public','cancelled','unsent') OR (r.kind='nonsubmitted' AND EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE workspace_id=n.workspace_id AND id=r.phase_id AND kind='initialize'));
 expected_state:=CASE WHEN r.kind='public' THEN 'published' WHEN r.kind='cancelled' THEN 'cancelled' WHEN terminal THEN 'failed' WHEN r.kind IN ('prerequisites','container','container_status','media') THEN 'ready' ELSE 'unknown' END;
 IF n.state<>expected_state OR n.final_outcome_id IS DISTINCT FROM (CASE WHEN terminal THEN r.id ELSE NULL END) OR n.remote_id IS DISTINCT FROM (CASE WHEN r.kind='media' THEN r.remote_id ELSE old_row.remote_id END) OR n.provider_operation_id IS DISTINCT FROM (CASE WHEN r.kind='container' THEN r.provider_receipt->>'containerId' ELSE old_row.provider_operation_id END) OR n.instagram_container_outcome_id IS DISTINCT FROM (CASE WHEN r.kind='container' THEN r.id ELSE old_row.instagram_container_outcome_id END) OR n.instagram_media_outcome_id IS DISTINCT FROM (CASE WHEN r.kind='media' THEN r.id ELSE old_row.instagram_media_outcome_id END) THEN RAISE EXCEPTION 'Closed original Instagram outcome transition differs' USING ERRCODE='23514'; END IF;
 RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_assert_terminal(w uuid,op uuid,result uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE o publishing_pilot_post_operations;r publishing_pilot_post_outcomes;p publishing_pilot_post_phases;source publishing_pilot_post_phases;receipt publishing_instagram_public_receipts;
BEGIN
 SELECT * INTO STRICT o FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op;
 SELECT * INTO STRICT r FROM publishing_pilot_post_outcomes WHERE workspace_id=w AND operation_id=op AND id=result;
 IF (o.protocol='pilot_publishing_post_v3' AND r.protocol=o.protocol AND publishing_post_v3_assert_bound(w,op) AND o.final_outcome_id=result AND o.version=r.producer_version AND r.result_hash=publishing_post_outcome_hash(r)) IS NOT TRUE THEN RAISE EXCEPTION 'Original Instagram terminal proof differs' USING ERRCODE='23514'; END IF;
 IF r.phase_id IS NOT NULL THEN
  SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND id=r.phase_id;
  IF r.job_fence<>p.job_fence OR r.producer_version<>p.operation_version+1 THEN RAISE EXCEPTION 'Original Instagram terminal source differs' USING ERRCODE='23514'; END IF;
 END IF;
 IF r.kind='public' AND o.state='published' AND r.remote_id=o.remote_id AND p.kind IN ('verify','recover') AND NOT publishing_post_v3_has_operation_locator_anomaly(w,op) THEN
  source:=p;
  IF p.kind='recover' THEN
   SELECT q.* INTO STRICT source FROM publishing_pilot_post_phases q JOIN publishing_evidence_inbox e ON e.workspace_id=q.workspace_id AND e.id=p.recovery_evidence_id AND q.id::text=e.redacted_evidence->>'phaseId' WHERE q.workspace_id=w AND q.operation_id=op;
  END IF;
  SELECT * INTO receipt FROM publishing_instagram_public_receipts WHERE workspace_id=w AND id=r.instagram_public_receipt_id;
  IF receipt.id IS NOT NULL AND source.kind='verify' AND receipt.operation_id=op AND receipt.phase_id=source.id AND receipt.job_fence=source.job_fence AND receipt.request_digest=source.request_digest AND receipt.result_hash=publishing_instagram_public_receipt_hash(receipt) AND receipt.result_hash=r.evidence_hash AND receipt.original_container_id=o.provider_operation_id AND receipt.original_media_id=o.remote_id AND receipt.original_owner_id=o.provider_subject THEN RETURN 'capture'; END IF;
 ELSIF r.kind IN ('cancelled','unsent') AND o.state=(CASE WHEN r.kind='cancelled' THEN 'cancelled' ELSE 'failed' END) AND r.phase_id IS NULL AND o.provider_operation_id IS NULL AND o.remote_id IS NULL AND o.instagram_container_outcome_id IS NULL AND o.instagram_media_outcome_id IS NULL AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND kind IN ('initialize','publish')) THEN RETURN 'release';
 ELSIF r.kind='nonsubmitted' AND o.state='failed' AND p.kind='initialize' AND r.reason IN ('deadline_before_dispatch','local_precondition_before_dispatch') AND o.provider_operation_id IS NULL AND o.remote_id IS NULL AND o.instagram_container_outcome_id IS NULL AND o.instagram_media_outcome_id IS NULL AND (SELECT count(*) FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND kind='initialize')=1 AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases WHERE workspace_id=w AND operation_id=op AND kind='publish') THEN RETURN 'release';
 END IF;
 RAISE EXCEPTION 'Unknown/nonpublic/possibly invoked Instagram content remains held' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE FUNCTION publishing_post_v3_check_late(n publishing_evidence_inbox) RETURNS publishing_evidence_inbox LANGUAGE plpgsql AS $$
DECLARE o publishing_pilot_post_operations;p publishing_pilot_post_phases;r jsonb;receipt publishing_instagram_public_receipts;valid boolean:=false;
BEGIN
 SELECT op.* INTO STRICT o FROM publishing_pilot_post_operations op WHERE op.workspace_id=n.workspace_id AND op.job_id=n.job_id AND op.id::text=n.redacted_evidence->>'operationId' AND op.protocol='pilot_publishing_post_v3';
 SELECT * INTO STRICT p FROM publishing_pilot_post_phases WHERE workspace_id=o.workspace_id AND operation_id=o.id AND id::text=n.redacted_evidence->>'phaseId' AND job_fence=n.fence AND protocol=o.protocol;
 r:=n.redacted_evidence->'outcome';
 IF (publishing_instagram_exact_object(n.redacted_evidence,ARRAY['protocol','operationId','phaseId','sourceKind','sourceRequestDigest','outcome']) AND n.redacted_evidence->>'sourceKind'=p.kind AND n.redacted_evidence->>'sourceRequestDigest'=p.request_digest AND p.request_digest=publishing_post_v3_phase_request_digest(p) AND octet_length(n.redacted_evidence::text)<=12000 AND jsonb_typeof(r)='object' AND (SELECT count(*) FROM publishing_evidence_inbox WHERE workspace_id=o.workspace_id AND job_id=o.job_id AND redacted_evidence->>'protocol'='pilot_publication_late_v3')<100) IS NOT TRUE THEN RAISE EXCEPTION 'Bounded exact original Instagram late source required' USING ERRCODE='23514'; END IF;
 IF p.kind='initialize' AND r->>'kind'='container' THEN
  valid:=publishing_instagram_exact_object(r,ARRAY['kind','providerReceipt']) AND publishing_instagram_provider_receipt_shape('container',NULL,r->'providerReceipt');
 ELSIF p.kind='publish' AND r->>'kind'='media' THEN
  valid:=publishing_instagram_exact_object(r,ARRAY['kind','remoteId','providerReceipt']) AND publishing_instagram_provider_receipt_shape('media',NULL,r->'providerReceipt') AND r->'providerReceipt'->>'containerId'=o.provider_operation_id AND r->>'remoteId'=r->'providerReceipt'->>'mediaId';
 ELSIF p.kind='verify' AND r->>'kind'='public' THEN
  SELECT * INTO receipt FROM publishing_instagram_public_receipts WHERE workspace_id=o.workspace_id AND id::text=r->>'publicReceiptId';
  valid:=publishing_instagram_exact_object(r,ARRAY['kind','remoteId','evidenceHash','publicReceiptId','providerReceipt']) AND publishing_instagram_provider_receipt_shape('public',NULL,r->'providerReceipt') AND receipt.id IS NOT NULL AND receipt.id::text=r->'providerReceipt'->>'receiptId' AND receipt.operation_id=o.id AND receipt.phase_id=p.id AND receipt.job_fence=p.job_fence AND receipt.request_digest=p.request_digest AND receipt.original_container_id=o.provider_operation_id AND receipt.original_media_id=o.remote_id AND receipt.original_owner_id=o.provider_subject AND r->>'remoteId'=o.remote_id AND receipt.result_hash=r->>'evidenceHash' AND receipt.result_hash=publishing_instagram_public_receipt_hash(receipt);
 ELSIF p.kind='verify' AND r->>'kind'='unknown' AND r->>'reason'='original_locator_conflict' THEN
  valid:=publishing_instagram_exact_object(r,ARRAY['kind','reason','providerReceipt']) AND publishing_instagram_provider_receipt_shape('unknown','original_locator_conflict',r->'providerReceipt') AND (o.provider_operation_id IS NULL OR (r->'providerReceipt'->'containerIds') ? o.provider_operation_id) AND (o.remote_id IS NULL OR (r->'providerReceipt'->'mediaIds') ? o.remote_id);
 END IF;
 IF valid IS NOT TRUE THEN RAISE EXCEPTION 'Late receipt is not an exact original Instagram known fact' USING ERRCODE='23514'; END IF;
 n.evidence_digest:=encode(digest(convert_to(n.redacted_evidence::text,'UTF8'),'sha256'),'hex');RETURN n;
END $$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_operation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r publishing_pilot_post_outcomes; p publishing_pilot_post_phases;
BEGIN
 IF TG_OP='INSERT' AND publishing_post_v3_has_workspace_locator_anomaly(NEW.workspace_id) THEN RAISE EXCEPTION 'Known original Instagram locator anomaly blocks new admission' USING ERRCODE='23514'; END IF;
 IF TG_OP<>'DELETE' AND NEW.protocol='pilot_publishing_post_v3' THEN RETURN publishing_post_v3_check_operation(NEW,OLD,TG_OP); END IF;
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
 IF TG_OP='INSERT' AND NEW.kind IN ('initialize','upload','creator_check','preflight','publish') AND publishing_post_v3_has_workspace_locator_anomaly(NEW.workspace_id) THEN RAISE EXCEPTION 'Known original Instagram locator anomaly blocks new content' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND NEW.protocol='pilot_publishing_post_v3' THEN RETURN publishing_post_v3_check_phase(NEW); END IF;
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
 IF TG_OP='INSERT' AND NEW.protocol='pilot_publishing_post_v3' THEN RETURN publishing_post_v3_check_outcome(NEW); END IF;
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
 IF EXISTS(SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op AND protocol='pilot_publishing_post_v3') THEN RETURN publishing_post_v3_assert_terminal(w,op,result); END IF;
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
 IF TG_OP IN ('UPDATE','DELETE') AND OLD.redacted_evidence->>'protocol'='pilot_publication_late_v3' THEN RAISE EXCEPTION 'Immutable original Instagram late evidence' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND NEW.redacted_evidence->>'protocol'='pilot_publication_late_v3' THEN RETURN publishing_post_v3_check_late(NEW); END IF;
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_assert_admission_registered25(w uuid,a uuid,jid uuid,pid uuid,rev integer,d text,aid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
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
CREATE OR REPLACE FUNCTION publishing_post_assert_admission(w uuid,a uuid,jid uuid,pid uuid,rev integer,d text,aid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN publishing_post_v3_has_workspace_locator_anomaly(w) THEN false ELSE CASE WHEN EXISTS(SELECT 1 FROM publishing_placement_snapshots WHERE workspace_id=w AND placement_id=pid AND revision=rev AND mode='instagram_reels') THEN publishing_post_v3_assert_admission(w,a,jid,pid,rev,d,aid) ELSE publishing_post_assert_admission_registered25(w,a,jid,pid,rev,d,aid) END END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_assert_bound_registered25(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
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
CREATE OR REPLACE FUNCTION publishing_post_assert_bound(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op AND protocol='pilot_publishing_post_v3') THEN publishing_post_v3_assert_bound(w,op) ELSE publishing_post_assert_bound_registered25(w,op) END
$$;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations DROP CONSTRAINT publishing_post_operation_protocol_ck;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_protocol_ck CHECK ((((((protocol='pilot_publishing_post_v1' AND provider='youtube' AND creator_receipt_id IS NULL AND provider_operation_id IS NULL) OR (protocol='pilot_publishing_post_v2' AND provider='tiktok' AND creator_receipt_id IS NOT NULL AND next_offset=0 AND (provider_operation_id IS NULL OR length(provider_operation_id) BETWEEN 1 AND 64))) IS TRUE)) OR (protocol='pilot_publishing_post_v3' AND provider='instagram' AND creator_receipt_id IS NULL AND next_offset=0 AND sealed_session IS NULL AND session_key_id IS NULL AND (provider_operation_id IS NULL OR provider_operation_id ~ '^[1-9][0-9]{0,63}$') AND (remote_id IS NULL OR remote_id ~ '^[1-9][0-9]{0,63}$'))) IS TRUE);
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases DROP CONSTRAINT publishing_post_phase_kind_ck;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_phases ADD CONSTRAINT publishing_post_phase_kind_ck CHECK (((((((protocol='pilot_publishing_post_v1' AND kind IN ('initialize','upload','probe','verify','recover') AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL) OR (protocol='pilot_publishing_post_v2' AND kind IN ('creator_check','initialize','probe','verify','recover') AND start_offset=0 AND ((kind='initialize' AND fetch_token_hash ~ '^[a-f0-9]{64}$' AND fetch_expires_at>created_at AND fetch_expires_at<=created_at+interval '15 minutes') OR (kind<>'initialize' AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL)))) AND request_digest ~ '^[a-f0-9]{64}$' AND ((kind='recover')=(recovery_evidence_id IS NOT NULL))) IS TRUE)) OR (protocol='pilot_publishing_post_v3' AND kind IN ('preflight','initialize','probe','publish','verify','recover') AND start_offset=0 AND request_digest ~ '^[a-f0-9]{64}$' AND ((kind='recover')=(recovery_evidence_id IS NOT NULL)) AND ((kind='initialize' AND fetch_token_hash ~ '^[a-f0-9]{64}$' AND fetch_expires_at>created_at AND fetch_expires_at<=created_at+interval '24 hours') OR (kind<>'initialize' AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL)))) IS TRUE);
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes DROP CONSTRAINT publishing_post_outcome_matrix_ck;
--> statement-breakpoint
ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_outcome_matrix_ck CHECK ((((((protocol='pilot_publishing_post_v1' AND provider_receipt IS NULL AND (((kind='session' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) BETWEEN 29 AND 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND evidence_hash IS NULL) OR (kind='progress' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND next_offset BETWEEN 0 AND 52428800 AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='video' AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) BETWEEN 1 AND 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='public' AND phase_id IS NOT NULL AND reason IS NULL AND length(remote_id) BETWEEN 1 AND 256 AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$') OR (kind='unknown' AND phase_id IS NOT NULL AND reason IN ('request_uncertain','evidence_unavailable','provider_failed','authority_unavailable','configuration_unavailable') AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='nonsubmitted' AND phase_id IS NOT NULL AND reason='deadline_before_dispatch' AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='cancelled' AND phase_id IS NULL AND reason='cancelled_before_claim' AND job_fence=0 AND actor_user_id IS NOT NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL) OR (kind='unsent' AND phase_id IS NULL AND reason IN ('authority_revoked','grant_revoked','schedule_overdue') AND job_fence=0 AND actor_user_id IS NULL AND remote_id IS NULL AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL)) IS TRUE)) OR (protocol='pilot_publishing_post_v2' AND (provider_receipt IS NULL OR octet_length(provider_receipt::text)<=32768) AND (next_offset IS NULL AND (
 (kind='creator' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_creator_check_v1' AND jsonb_typeof(provider_receipt->'eligible')='boolean' AND jsonb_typeof(provider_receipt->'creator')='object')
 OR (kind='session' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) BETWEEN 29 AND 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_session_v1' AND length(provider_receipt->>'publishId') BETWEEN 1 AND 64 AND provider_receipt->>'sourceTokenDigest' ~ '^[a-f0-9]{64}$' AND provider_receipt->>'sourceExpiresAtMs' ~ '^[0-9]{1,16}$')
 OR (kind='processing' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PROCESSING_DOWNLOAD')
 OR (kind='public' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id ~ '^[0-9]{1,20}$' AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$' AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_array_length(provider_receipt->'publicIds')=1)
 OR (kind='unknown' AND phase_id IS NOT NULL AND reason IN ('request_uncertain','evidence_unavailable','provider_failed','authority_unavailable','configuration_unavailable','public_cardinality_unavailable') AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND ((reason='public_cardinality_unavailable' AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_array_length(provider_receipt->'publicIds') BETWEEN 1 AND 100) OR (reason<>'public_cardinality_unavailable' AND provider_receipt IS NULL)))
 OR (kind='nonsubmitted' AND phase_id IS NOT NULL AND reason='deadline_before_dispatch' AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL)
 OR (kind='cancelled' AND phase_id IS NULL AND reason='cancelled_before_content' AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NOT NULL)
 OR (kind='unsent' AND phase_id IS NULL AND reason IN ('authority_revoked','grant_revoked','schedule_overdue') AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL)
)))) IS TRUE)) OR (protocol='pilot_publishing_post_v3' AND next_offset IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND (provider_receipt IS NULL OR octet_length(provider_receipt::text)<=8192) AND publishing_instagram_provider_receipt_shape(kind,reason,provider_receipt) AND ((phase_id IS NOT NULL AND actor_user_id IS NULL AND ((kind IN ('prerequisites','container','container_status','media') AND reason IS NULL AND evidence_hash IS NULL AND ((kind='media' AND remote_id=provider_receipt->>'mediaId') OR (kind<>'media' AND remote_id IS NULL))) OR (kind='public' AND reason IS NULL AND remote_id ~ '^[1-9][0-9]{0,63}$' AND evidence_hash ~ '^[a-f0-9]{64}$' AND instagram_public_receipt_id::text=provider_receipt->>'receiptId') OR (kind='unknown' AND reason IN ('request_uncertain','evidence_unavailable','provider_failed','authority_unavailable','configuration_unavailable','original_locator_conflict') AND remote_id IS NULL AND evidence_hash IS NULL) OR (kind='nonsubmitted' AND reason IN ('deadline_before_dispatch','local_precondition_before_dispatch') AND remote_id IS NULL AND evidence_hash IS NULL))) OR (phase_id IS NULL AND provider_receipt IS NULL AND remote_id IS NULL AND evidence_hash IS NULL AND ((kind='cancelled' AND reason='cancelled_before_content' AND actor_user_id IS NOT NULL) OR (kind='unsent' AND reason IN ('authority_revoked','grant_revoked','schedule_overdue') AND actor_user_id IS NULL)))))) IS TRUE);
