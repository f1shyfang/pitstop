# Outcome feed continuation verification

Status: defect reproduced before fix; corrected source and five route cases pass. Root integrated gates pass. Fresh independent review and new PR CI remain pending. PR76 merged as4eb13517 after exact-head CI and independent verification.

The repository limits returned feed events, but public composition currently advances the cursor to the observed head watermark. A page of two events from a five-event backlog therefore acknowledges three events it did not return. The existing specification requires the last actually emitted position.

The correction will keep watermark as the observed head and return a continuation cursor for the last emitted event. A normal empty page retains inputafter. Existing resync snapshots retain watermark cursor semantics. SQL, authorization, cursor encoding/parser, response shape and durable state remain unchanged. Existing snapshot size/redaction and generation limitations are separate, not claimed solved.

Account pagination was investigated first, including ConnectionsClient page draining, but this concrete event-loss bug takes priority. No client or React change is included. The primary worktree retains its initially prepared account-pagination directory name; the branch and evidence identify the feed increment.

Baseline at40bf2b62 passed232 tests, with15 skipped and4 TODOs. Independent PR76 shipping check personally passed10 bound-route tests on unchanged product source. The next test uses the actual feed route, real database-backed Identity admission and an external Clerk stub. No extra native test is needed for a composition-only cursor choice with unchanged SQL/transaction behavior.

A raw transcript artifact is unavailable. Source, retained command logs and tool observations will support the append-only decision trail and independent final audit. Original dirty checkout remains untouched. Existing dependencies are reused without installation; no live auth/provider/deployment acceptance is claimed. New-head canonical CI/build remains required before any later merge.

Root integrated verification on453b743a:35files passed,4skipped;237tests passed,15skipped,4TODO. Type generation and TypeScript pass. Full web Biome passes with727 existing warnings and26infos; no fixes applied. Generated next-env restored. Five added route cases use database-backed Identity with external Clerk mocked; this is not live Clerk/provider evidence. No migration/SQL changes or new native concurrency claims.
