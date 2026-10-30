# Review, approval and scheduling verification

Implemented on `MichaelF/review-approval-scheduling`, based on `09e0c257c1f51bdac34d308fdd2097bb0e9f7f25`. Local implementation commits bind Planning review/approval references and add immutable Publishing review/confirmation; the final UI and verification skill update follow them. No deployment or production database migration was performed.

## Behavior

Brief review sends the current Brand revision and validates the workspace's actual audience, selected active angles and current organic account fingerprints. Approval revalidates the frozen brief. Studio now offers placement review and explicit approval/scheduling for eligible ready videos. Confirmation rechecks account/campaign/entitlement/media provenance, promotes temporary media retention, and atomically writes approval and one future job bound to the immutable snapshot revision/digest, deadline and required role. Durable command replay and native locking prevent duplicate jobs on retries/concurrent confirmation.

The UI invalidates review when intent changes, offers a fresh review after expiry, preserves command keys after network loss, prevents parent-dialog Escape from discarding in-flight scheduling, and removes the approval action after success. Migration `0008_publishing_scheduling.sql` is additive and includes short explicit retention constraint names and existing command-primary-key parity handling.

## Verification

- Planning/Studio/UI adapter group: 78 tests passed.
- Scheduling/media/time/migration/dialog group: 40 tests passed, including fresh and upgrade migrations, provenance changes, expiry, authorization, rollback and retention promotion.
- Native PostgreSQL 17 concurrency tests: 2 passed on an attested, disposable loopback cluster.
- Final dialog/scheduling UI regression group: 10 passed; TypeScript `tsc --noEmit` passed.
- Independent backend cross-layer review and UI review are clean after fixes. Changed TypeScript files pass Biome with existing warnings in shared files; no lint errors. `git diff --check` and helper syntax checks pass.

These overlapping test groups are reported separately, not summed.

## Browser proof and boundaries

The maintained recipe is [.cursor/skills/verify-slowlane/SKILL.md](../../.cursor/skills/verify-slowlane/SKILL.md), with the [Publishing map](../../.cursor/skills/verify-slowlane/features/publishing-scheduling.md). The full proof uses a fresh isolated Next development checkout, all nine journal migrations, PostgreSQL 17, real disposable Clerk development authentication, and normal browser controls. It creates/renames/switches workspaces, discovers Studio, saves/reopens a draft, creates an audience and five angles, completes and reviews a campaign with the current Brand reference, approves it, checks the alternate planner/incomplete draft, reviews a placement, edits its caption, reviews again, explicitly approves/schedules, and reloads Calendar. Scoped SQL corroborates one approved review, one future job with matching revision/digest and one permanent media retention.

External prerequisites are explicitly synthetic: a correctly encrypted YouTube account credential, approved paid Billing entitlement, and coherent ready Creative output/quote/generation-job/annotation/provenance with a local MP4. The production vault, account-capability, hash, private-storage and entitlement contracts execute. Only external PutObject response and the fake S3 read hostname are simulated. The standalone Billing setup supplies the attested workspace owner's actor because it runs outside a Next request; browser scheduling uses normal Clerk request authentication. The helper never seeds the campaign, brief, campaign approval, placement, Publishing review or Publishing job under test.

No live OAuth, purchase, media generation, object upload, social dispatch or provider acceptance is certified. Workers are disabled; scheduling proof ends at durable future work and Calendar. Relay is excluded from this focused rerun and was not charged to the authorized OpenAI key.

## Retained evidence

The first complete passing run is `/Users/mf/.codex/verification/slowlane/20261030-scheduling-e2e-6/`. It contains thirteen passing authenticated checks, zero browser errors, the scheduled Calendar screenshot and `scheduled-database-proof.json`. Owned Clerk fixtures and local processes/scratch were removed while evidence was retained.

Earlier failed attempts remain recorded and cleaned. They exposed verification setup issues (CIDR normalization, disk cache exhaustion, standalone server-module loading, SQL parameter typing, and credential subject binding); none were bypassed by seeding the records under test. The launcher disables webpack disk caching only in its disposable configuration and links public assets read-only to reduce disk use. Producer setup now checks the real account adapter before the journey starts.

Final confirmation: `/Users/mf/.codex/verification/slowlane/20261030-scheduling-final/` passes all thirteen authenticated checks and the anonymous landing/auth navigation journey. Browser errors are empty. `source-state.json` and `verified-source.diff` preserve attribution: all 34 changed application files match the isolated tested copy. `scheduled-database-proof.json` verifies exactly one future job, approval and permanent retention for the scheduled placement. A separate unscheduled first-review draft remains after the deliberate caption edit; it has no job or approval. The first anonymous attempt hit a screenshot timeout while two browsers ran; its artifacts remain under `landing-attempt-1/`, and the sequential retry passed. Clerk user/organization cleanup passed. The local stack and scratch were removed, `run.json` records `cleaned: true`, and all evidence survived teardown.
