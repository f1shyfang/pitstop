// Static predicates for creative_media aliased as m. Keep Instagram preparation,
// technical and approval evidence consistent across selection and final checks.
export const instagramDerivedMedia = `(EXISTS(SELECT 1 FROM creative_instagram_copy_preparations p WHERE p.workspace_id=m.workspace_id AND p.output_media_id=m.id)
     OR EXISTS(SELECT 1 FROM creative_instagram_technical_receipts r WHERE r.workspace_id=m.workspace_id AND r.media_id=m.id)
     OR EXISTS(SELECT 1 FROM creative_instagram_copy_approvals a WHERE a.workspace_id=m.workspace_id AND a.media_id=m.id))`;

// Filter before pagination. The mutation still verifies the exact version,
// storage allocation and upload evidence under lock.
export const messageMediaCandidate = `m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed'
 AND m.context IN ('composer','library','custom') AND m.source_job_id IS NULL
 AND m.quota_ledger_family='pilot' AND m.reservation_id IS NOT NULL
 AND m.storage_version IS NOT NULL AND m.checksum_sha256 IS NOT NULL
 AND ((m.mime IN ('image/jpeg','image/png','image/webp') AND m.byte_size BETWEEN 1 AND 10485760)
   OR (m.mime IN ('video/mp4','video/quicktime') AND m.byte_size BETWEEN 1 AND 52428800))
 AND NOT ${instagramDerivedMedia}`;
