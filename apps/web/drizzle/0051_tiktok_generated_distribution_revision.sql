ALTER TABLE "publishing_placement_snapshots" DROP CONSTRAINT "publishing_snapshot_dcr_pair_ck";--> statement-breakpoint
ALTER TABLE "publishing_placement_snapshots" ADD CONSTRAINT "publishing_snapshot_dcr_pair_ck" CHECK ((distribution_revision_id IS NULL AND distribution_content_digest IS NULL) OR (distribution_revision_id IS NOT NULL AND distribution_content_digest IS NOT NULL AND distribution_content_digest ~ '^[0-9a-f]{64}$' AND mode IN ('youtube_shorts', 'tiktok_direct')));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION creative_dcr_snapshot_matches(s publishing_placement_snapshots) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN s.distribution_revision_id IS NULL THEN s.distribution_content_digest IS NULL ELSE EXISTS(
 SELECT 1 FROM creative_distribution_content_revisions r WHERE r.workspace_id=s.workspace_id AND r.id=s.distribution_revision_id
 AND r.content_digest=s.distribution_content_digest AND r.content_digest=creative_dcr_content_digest(r)
 AND s.mode IN ('youtube_shorts', 'tiktok_direct') AND r.creative_version_id=s.creative_version_id AND r.media_id=s.media_id
 AND r.media_version::text=s.asset_version AND r.caption=s.caption AND r.annotation_revision>0
 AND r.source_job_id=s.provenance_source_id AND r.execution_approval_id=s.execution_approval_id
 AND r.original_source_revision=s.source_revision AND r.original_approval_digest=s.provenance_approval_digest
 AND r.object_version=s.immutable_object_version AND r.checksum_sha256=s.media_sha256
 AND r.byte_size=s.media_bytes AND r.content_type=s.media_content_type AND r.policy_revision=s.disclosure_policy_revision
 AND s.disclosures @> r.mandatory_disclosures
 ) END
$$;
