--> statement-breakpoint
CREATE FUNCTION creative_dcr_content_digest(r creative_distribution_content_revisions) RETURNS text LANGUAGE sql IMMUTABLE AS $$
 SELECT encode(digest(convert_to(jsonb_build_array(r.protocol,r.provenance_tag,r.workspace_id,r.id,
 r.creative_version_id,r.media_id,r.media_version,r.annotation_revision_id,r.annotation_revision,r.caption,
 r.source_job_id,r.execution_approval_id,r.original_annotation_revision_id,r.original_source_revision,r.original_approval_digest,
 r.object_key,r.object_version,r.checksum_sha256,r.byte_size,r.content_type,r.mandatory_facts,r.mandatory_disclosures,r.policy_revision)::text,'UTF8'),'sha256'),'hex')
$$;
--> statement-breakpoint
CREATE FUNCTION creative_dcr_birth_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_digest text;
BEGIN
 expected_digest:=creative_dcr_content_digest(NEW);
 IF NEW.content_digest IS NOT NULL AND NEW.content_digest IS DISTINCT FROM expected_digest THEN
  RAISE EXCEPTION 'Distribution content digest mismatch' USING ERRCODE='23514';
 END IF;
 NEW.content_digest:=expected_digest;
 IF NEW.created_at IS DISTINCT FROM CURRENT_TIMESTAMP THEN RAISE EXCEPTION 'Distribution content birth timestamp mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER creative_dcr_birth_guard BEFORE INSERT ON creative_distribution_content_revisions FOR EACH ROW EXECUTE FUNCTION creative_dcr_birth_guard();
--> statement-breakpoint
CREATE FUNCTION creative_dcr_assert_generated(r creative_distribution_content_revisions, require_ready boolean) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(
 SELECT 1 FROM creative_variants v
 JOIN creative_creatives c ON c.workspace_id=v.workspace_id AND c.id=v.creative_id
 JOIN creative_media m ON m.workspace_id=v.workspace_id AND m.id=r.media_id
 JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id
 JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
 JOIN creative_annotation_revisions original ON original.workspace_id=v.workspace_id AND original.variant_id=v.id AND original.id=r.original_annotation_revision_id
 JOIN creative_annotation_revisions selected ON selected.workspace_id=v.workspace_id AND selected.variant_id=v.id AND selected.id=r.annotation_revision_id
 WHERE v.workspace_id=r.workspace_id AND v.id=r.creative_version_id
 AND j.id=r.source_job_id AND q.id=r.execution_approval_id AND q.consumed_by_job_id=j.id AND q.approved_at IS NOT NULL
 AND j.execution_state='output_verified' AND j.settlement_state='captured'
 AND j.input_snapshot=q.input_snapshot AND j.input_hash=q.input_hash AND q.input_hash=r.original_approval_digest
 AND j.input_snapshot->>'variantId'=v.id::text AND j.input_snapshot->>'creativeId'=c.id::text
 AND j.input_snapshot->>'annotationRevisionId'=original.id::text AND original.revision=r.original_source_revision
 AND selected.revision=r.annotation_revision AND selected.caption=r.caption
 AND m.context='generated_output' AND m.object_key=r.object_key AND m.storage_version=r.object_version
 AND m.checksum_sha256=r.checksum_sha256 AND m.byte_size=r.byte_size AND m.mime=r.content_type
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(j.result_manifest->'objects')='array' THEN j.result_manifest->'objects' ELSE '[]'::jsonb END) o
   WHERE o->>'assetId'=m.id::text AND o->>'objectKey'=r.object_key AND o->>'objectVersion'=r.object_version
   AND o->>'checksumSha256'=r.checksum_sha256 AND o->>'mime'=r.content_type AND o->>'byteSize'=r.byte_size::text)
 AND (NOT require_ready OR (c.archived_at IS NULL AND v.lifecycle<>'archived' AND m.status='ready'
   AND m.version=r.media_version AND m.quota_state='committed' AND m.upload_state='complete'
   AND NOT EXISTS(SELECT 1 FROM creative_generated_output_deletions d WHERE d.workspace_id=r.workspace_id AND d.media_id=r.media_id)))
 ) AND r.protocol='creative_generated_content_v1' AND r.provenance_tag='generated' AND r.policy_revision=1
 AND r.mandatory_disclosures='["synthetic_media"]'::jsonb AND r.mandatory_facts='{"generated":true,"syntheticMedia":true}'::jsonb
 AND r.content_digest=creative_dcr_content_digest(r)
$$;
--> statement-breakpoint
CREATE FUNCTION creative_dcr_commit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_revision creative_distribution_content_revisions;
BEGIN
 SELECT * INTO current_revision FROM creative_distribution_content_revisions WHERE workspace_id=NEW.workspace_id AND id=NEW.id;
 IF NOT FOUND OR creative_dcr_assert_generated(current_revision,true) IS DISTINCT FROM true
 OR NOT EXISTS(SELECT 1 FROM identity_memberships m WHERE m.workspace_id=NEW.workspace_id AND m.user_id=NEW.created_by)
 OR NOT EXISTS(SELECT 1 FROM identity_audit_events a WHERE a.id=NEW.birth_audit_id AND a.workspace_id=NEW.workspace_id
   AND a.actor_user_id=NEW.created_by AND a.actor_kind='user' AND a.action='creative.distribution_revision.created'
   AND a.target_type='distribution_revision' AND a.target_id=NEW.id::text
   AND a.metadata=jsonb_build_object('protocol','creative_generated_content_v1')
   AND a.xmin::text::bigint=mod(txid_current(),4294967296)) THEN
  RAISE EXCEPTION 'Distribution content requires current generated proof, member and original audit' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER creative_dcr_commit_guard AFTER INSERT ON creative_distribution_content_revisions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION creative_dcr_commit_guard();
--> statement-breakpoint
CREATE FUNCTION creative_dcr_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Distribution content revision is immutable' USING ERRCODE='55000'; END $$;
--> statement-breakpoint
CREATE TRIGGER creative_dcr_immutable BEFORE UPDATE OR DELETE ON creative_distribution_content_revisions FOR EACH ROW EXECUTE FUNCTION creative_dcr_immutable();
--> statement-breakpoint
CREATE TRIGGER creative_dcr_no_truncate BEFORE TRUNCATE ON creative_distribution_content_revisions FOR EACH STATEMENT EXECUTE FUNCTION creative_dcr_immutable();
--> statement-breakpoint
CREATE FUNCTION creative_dcr_snapshot_matches(s publishing_placement_snapshots) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN s.distribution_revision_id IS NULL THEN s.distribution_content_digest IS NULL ELSE EXISTS(
 SELECT 1 FROM creative_distribution_content_revisions r WHERE r.workspace_id=s.workspace_id AND r.id=s.distribution_revision_id
 AND r.content_digest=s.distribution_content_digest AND r.content_digest=creative_dcr_content_digest(r)
 AND s.mode='youtube_shorts' AND r.creative_version_id=s.creative_version_id AND r.media_id=s.media_id
 AND r.media_version::text=s.asset_version AND r.caption=s.caption AND r.annotation_revision>0
 AND r.source_job_id=s.provenance_source_id AND r.execution_approval_id=s.execution_approval_id
 AND r.original_source_revision=s.source_revision AND r.original_approval_digest=s.provenance_approval_digest
 AND r.object_version=s.immutable_object_version AND r.checksum_sha256=s.media_sha256
 AND r.byte_size=s.media_bytes AND r.content_type=s.media_content_type AND r.policy_revision=s.disclosure_policy_revision
 AND s.disclosures @> r.mandatory_disclosures
 ) END
$$;
--> statement-breakpoint
CREATE FUNCTION creative_dcr_snapshot_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
  IF EXISTS(SELECT 1 FROM publishing_placement_snapshots WHERE distribution_revision_id IS NOT NULL) THEN RAISE EXCEPTION 'Immutable distribution revision snapshot' USING ERRCODE='55000'; END IF;
  RETURN NULL;
 END IF;
 IF TG_OP<>'INSERT' THEN
  IF OLD.distribution_revision_id IS NOT NULL OR (TG_OP='UPDATE' AND NEW.distribution_revision_id IS NOT NULL) THEN RAISE EXCEPTION 'Immutable distribution revision snapshot' USING ERRCODE='55000'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 IF creative_dcr_snapshot_matches(NEW) IS DISTINCT FROM true THEN RAISE EXCEPTION 'Snapshot content revision binding mismatch' USING ERRCODE='23514'; END IF;
 IF NEW.distribution_revision_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM creative_distribution_content_revisions r WHERE r.workspace_id=NEW.workspace_id AND r.id=NEW.distribution_revision_id AND creative_dcr_assert_generated(r,true)) THEN
  RAISE EXCEPTION 'Snapshot distribution source is unavailable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER creative_dcr_snapshot_birth BEFORE INSERT ON publishing_placement_snapshots FOR EACH ROW EXECUTE FUNCTION creative_dcr_snapshot_guard();
--> statement-breakpoint
CREATE TRIGGER creative_dcr_snapshot_mutation BEFORE UPDATE OR DELETE ON publishing_placement_snapshots FOR EACH ROW EXECUTE FUNCTION creative_dcr_snapshot_guard();
--> statement-breakpoint
CREATE TRIGGER creative_dcr_snapshot_no_truncate BEFORE TRUNCATE ON publishing_placement_snapshots FOR EACH STATEMENT EXECUTE FUNCTION creative_dcr_snapshot_guard();
--> statement-breakpoint
CREATE FUNCTION creative_dcr_retention_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='TRUNCATE' THEN
  IF EXISTS(SELECT 1 FROM creative_distribution_retentions WHERE distribution_revision_id IS NOT NULL) THEN RAISE EXCEPTION 'Immutable distribution revision retention' USING ERRCODE='55000'; END IF;
  RETURN NULL;
 END IF;
 IF TG_OP='DELETE' THEN
  IF OLD.distribution_revision_id IS NOT NULL THEN RAISE EXCEPTION 'Immutable distribution revision retention' USING ERRCODE='55000'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.distribution_revision_id IS DISTINCT FROM OLD.distribution_revision_id OR NEW.distribution_content_digest IS DISTINCT FROM OLD.distribution_content_digest THEN RAISE EXCEPTION 'Immutable retention content binding' USING ERRCODE='55000'; END IF;
  IF OLD.distribution_revision_id IS NOT NULL AND ((to_jsonb(NEW)-'released_at') IS DISTINCT FROM (to_jsonb(OLD)-'released_at') OR (OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at)) THEN RAISE EXCEPTION 'Immutable distribution retention proof' USING ERRCODE='55000'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.distribution_revision_id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM creative_distribution_content_revisions r JOIN publishing_placement_snapshots s ON s.workspace_id=r.workspace_id AND s.distribution_revision_id=r.id
 WHERE r.workspace_id=NEW.workspace_id AND r.id=NEW.distribution_revision_id AND r.content_digest=NEW.distribution_content_digest
 AND s.placement_id=NEW.placement_id AND s.revision=NEW.placement_revision AND creative_dcr_snapshot_matches(s)
 AND r.creative_version_id=NEW.creative_version_id AND r.media_id=NEW.media_id AND r.media_version=NEW.media_version
 AND r.source_job_id=NEW.source_job_id AND r.execution_approval_id=NEW.execution_approval_id AND r.original_source_revision=NEW.source_revision
 AND r.policy_revision=NEW.disclosure_policy_revision AND r.mandatory_disclosures=NEW.mandatory_disclosures
 AND r.object_key=NEW.object_key AND r.object_version=NEW.object_version AND r.checksum_sha256=NEW.checksum_sha256
 AND r.byte_size=NEW.byte_size AND r.content_type=NEW.content_type AND NEW.released_at IS NULL AND creative_dcr_assert_generated(r,true)
 ) THEN RAISE EXCEPTION 'Retention content revision binding mismatch' USING ERRCODE='23514'; END IF;
 IF NEW.distribution_revision_id IS NULL AND EXISTS(SELECT 1 FROM publishing_placement_snapshots s WHERE s.workspace_id=NEW.workspace_id AND s.placement_id=NEW.placement_id AND s.revision=NEW.placement_revision AND s.distribution_revision_id IS NOT NULL) THEN RAISE EXCEPTION 'Retention missing selected content revision' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER creative_dcr_retention_birth BEFORE INSERT ON creative_distribution_retentions FOR EACH ROW EXECUTE FUNCTION creative_dcr_retention_guard();
--> statement-breakpoint
CREATE TRIGGER creative_dcr_retention_mutation BEFORE UPDATE OR DELETE ON creative_distribution_retentions FOR EACH ROW EXECUTE FUNCTION creative_dcr_retention_guard();
--> statement-breakpoint
CREATE TRIGGER creative_dcr_retention_no_truncate BEFORE TRUNCATE ON creative_distribution_retentions FOR EACH STATEMENT EXECUTE FUNCTION creative_dcr_retention_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_assert_admission(w uuid,a uuid,jid uuid,pid uuid,rev integer,d text,aid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT (CASE WHEN publishing_post_v3_has_workspace_locator_anomaly(w) THEN false ELSE CASE WHEN EXISTS(SELECT 1 FROM publishing_placement_snapshots WHERE workspace_id=w AND placement_id=pid AND revision=rev AND mode='instagram_reels') THEN publishing_post_v3_assert_admission(w,a,jid,pid,rev,d,aid) ELSE publishing_post_assert_admission_registered25(w,a,jid,pid,rev,d,aid) END END)
 AND EXISTS(SELECT 1 FROM publishing_placement_snapshots s WHERE s.workspace_id=w AND s.placement_id=pid AND s.revision=rev AND creative_dcr_snapshot_matches(s)
 AND (s.distribution_revision_id IS NULL OR EXISTS(SELECT 1 FROM creative_distribution_retentions t WHERE t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision AND t.media_id=s.media_id AND t.released_at IS NULL AND t.distribution_revision_id=s.distribution_revision_id AND t.distribution_content_digest=s.distribution_content_digest)))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION publishing_post_assert_bound(w uuid,op uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT (CASE WHEN EXISTS(SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op AND protocol='pilot_publishing_post_v3') THEN publishing_post_v3_assert_bound(w,op) ELSE publishing_post_assert_bound_registered25(w,op) END)
 AND EXISTS(SELECT 1 FROM publishing_pilot_post_operations o JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision WHERE o.workspace_id=w AND o.id=op AND creative_dcr_snapshot_matches(s))
$$;
