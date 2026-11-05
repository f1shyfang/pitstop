# Independent fixed source-class backfill review

**PASS — bounded source correction.** The previously confirmed P2 backfill defect is fixed. This is not canonical migration, native test or feature acceptance.

Exact reviewed `/tmp/mvp-research-source-class-draft-20261105.sql` SHA256: **`3f4cf582cfe7d2f2e940c545b4595bd1e31eba1d70b2b317b67177d484649665`**. Observed repository HEAD: `4423cd7d0b32b765fb2efe6fc21031c8b01be9fa`.

All three backfill branches now require matching head and revision origin. The manual branch additionally requires both revision provider and provider_version NULL, matching the new-write manual provenance guard. Manual contamination and conflicting head/revision origin therefore take ELSE NULL instead of acquiring a known class. Supported ordinary manual rows still become manual_observation, never manual_review. Known Tavily/Meta classes remain derived from retained revision provider identity and supported head kind. Clearing provider fields on a redacted head does not lose known classification because head provider is not used.

I independently reconstructed the original backfill prefix in memory against the current CREATE FUNCTION/trigger suffix; the SHA256 exactly matches previously reviewed draft `9d56576a47e2f3bab69d74e2b452535c0bcf21ccf15c40291a3d6923d1bb83d6`. Thus only the intended backfill conditions changed; the trigger is byte-for-byte unchanged. The actual schema diff remains the previously reviewed nullable revision-only four-class CHECK plus the separately staged accounting discriminator. No default, extra class, head classification copy, content inference or metadata restoration was introduced.

Previous positive conclusions remain: new revision NULL fails; three-valued provenance conditions fail closed through IS NOT TRUE; class/identity provenance UPDATEs use IS DISTINCT FROM; prior unknown class blocks implicit reclassification; the exact tenant head is locked before sibling revision comparison; current erasure clears content without changing retained class/provenance. No additional finding in this bounded fix.

Root reports the old actual backfill reproduced six failures among twelve owned native fixtures and exact cleanup completed. That is context; this reviewer did not execute SQL or re-certify the pending green/trigger run. Native worker evidence must independently establish corrected fixture results and actual trigger behavior.

All integration limits remain: SQL is still unallocated/unexecuted by this reviewer; generated nullable column/CHECK and exact canonical migration/model/journal parity must accompany it. **Unamended legacy writers would still fail new revision inserts** and must be updated before this guard lands. Trusted new producer classification/delivery guards, correction/dedup and exact-revision DTO changes, privacy fences and native fresh/upgrade/rollback acceptance remain required. This source PASS does not mark those dependencies complete or activate research.

No DB, browser, provider, source/index/ref or original evidence changes occurred. Only this requested report was written; validation was static source review and in-memory hash reconstruction.
