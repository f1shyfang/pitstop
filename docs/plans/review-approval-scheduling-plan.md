# Review, approval and scheduling — Build Plan

Branch: MichaelF/review-approval-scheduling
Status: complete

## Stages
- [x] Stage 1: Production campaign review/approval adapters — done
- [x] Stage 2: Publishing immutable placement review and schedule confirmation — done
- [x] Stage 3: Studio controls, full isolated browser journey, independent review and fixes — done

## Requirements and contract

Implement the existing Planning and Publishing contracts in `docs/slowlane/feature-planning/planning/technical-spec.md` and `docs/slowlane/feature-planning/publishing/technical-spec.md`. User authorizes implementation and repeated fixes until the review → approval → scheduling journey passes; continue locally without further stage approvals. Push the verified branch and update PR 57 as explicitly authorized; do not deploy, publish a social post or write a production database.

Campaign review validates actual scoped Intelligence audience/angles and current Publishing organic account fingerprints in the same authorized AppTx. It captures current Brand knowledge and persists the immutable brief. Owner approval revalidates current frozen references and the exact brief/version. Missing paid-account authority remains unavailable, never assumed valid.

Manual scheduling validates an approved campaign when supplied, an actual ready/approved Creative video, current authorized account/mode and Billing entitlement. Review stores an immutable full placement snapshot/digest, including asset/storage versions and execution approval/provenance IDs/digest; explicit confirmation rechecks it and atomically stores approval, media retention and one future job with scheduled placement state. No network operation runs under database locks. Scheduling creates local durable future work; it does not claim the content was published. Changing intent requires a fresh review; concurrency/idempotency must prevent duplicate jobs.

The UI uses existing workspace-fenced API clients and accessible forms. The full proof must create/edit a campaign and a placement through actual browser controls, review, approve, confirm, reload and inspect Calendar plus persisted job/snapshot/review/retention state. No fixture may create the reviewed brief, approval, scheduled placement or job being tested. Isolated pre-existing provider account/media/entitlement fixtures may represent external producer boundaries, with exact setup disclosed and independent producer-contract checks retained; no live-provider acceptance is claimed. Prefer existing production producer adapters when preparing those fixtures.

## Verification

Focused domain/adapter/database tests for stale versions, foreign references, archived audience/angles, changed credential fingerprint, missing entitlements/provenance, modified digest, double confirmation and future-time/DST validation. Native PostgreSQL verifies atomic state/job creation and rollback. Typecheck/lint and browser proof against fresh isolated Next/PostgreSQL/Clerk test state. Each stage receives an independent adversarial review; final review covers cross-layer contract and cleanup. Failed browser runs retain evidence and clean their owned processes/fixtures before retry.

## Current stage detail

All stages complete. The missing Brand reference fix, production review/approval adapters, scheduling persistence/API and Studio controls are implemented. Final verification evidence is retained independently of cleaned scratch state; see docs/verification/2026-10-30-review-approval-scheduling.md.

## Decisions and deviations

- Existing user instruction is the implementation/plan authorization; no further plan sign-off requested.
- Existing workspace contains unrelated untracked artifacts; stage only explicit owned files.
- No automatic external push/PR or production DB operations. Remote merges are deferred while preserving the user's active checkout; use the current reconciled base and record it in proof.
- Existing specifications are design authority; their old planning-only restrictions do not override this user's explicit implementation request.

## Key facts

- Current base HEAD: 09e0c257c1f51bdac34d308fdd2097bb0e9f7f25.
- Planning public dependency error maps to PROVIDER_UNAVAILABLE (503).
- Publishing account source version fingerprints include vault/grants/provider capabilities; status alone is insufficient.
- Creative distribution adapter exists but requires authoritative evidence/storage wiring. Billing capacity runtime exists but Publishing composition currently passes null.
- Current Publishing schema has immutable placement snapshots, reviews, jobs and retention tables; inspect constraints before adding migration.

## Plan review corrections

Independent review identified four valid Stage 2 requirements, adopted before implementation: persist full asset/storage/provenance identity in the immutable snapshot/digest; store explicit review expiry and temporary retention with transaction-safe expiry/promotion; persist placement revision/digest, deadline and required role in each scheduled job; and use durable command-key plus canonical intent digest/result with a unique schedule per placement revision. Repair existing Publishing commands SQL/Drizzle primary-key parity. Add native concurrent confirm/expiry and changed-provenance tests.

Stage 1 complete: production references share the authenticated transaction, validate current organic account fingerprints and frozen context, and approval replays before dependency checks. Fixed account reference DTO casing. PGlite adapter tests 9 passed; focused repository/review group 22 passed; existing UI/Brand group passed after updating the intentional DTO assertion; tsc passed. Independent scoped adversarial review found no concrete issues. Stage 1 has no new UI flow; full successful UI review awaits populated producer fixtures in Stage 3.

Stage 2 complete: same-transaction production account/campaign/Billing/Creative adapters, immutable snapshot identity, fifteen-minute review retention, explicit confirm approval and unique future job with durable command replay. Added migration 0008; fresh and upgrade migration checks pass. Focused scheduling/media/time/migration/dialog group: 40 passed. Native PostgreSQL expiry-versus-confirm and concurrent-confirm cases: 2 passed. Independent backend review clean after fixing archived-parent rejection and refreshing the database clock before commit. Typecheck passes. Stage 3 browser proof currently running against isolated populated external producer fixtures; actual campaign/placement mutations remain UI-only.

Stage 3 complete: Studio schedule form and explicit immutable review/approval, fresh-review recovery, network retry keys, nested-modal keyboard fix and post-success action removal. Independent backend and UI reviews clean. Final isolated run passes thirteen authenticated checks plus anonymous navigation; zero browser errors. Current application bytes match the tested copy. Calendar reload and SQL verify one scheduled job/approval/permanent retention. Synthetic external producer boundary fully disclosed; no live social dispatch, generation, purchase or object upload claimed. All owned Clerk identities, Next/PostgreSQL processes and scratch cleaned; evidence remains at /Users/mf/.codex/verification/slowlane/20261030-scheduling-final/. No push, deployment, PR or production DB mutation performed.

## PR main reconciliation

User explicitly authorized merging current main, resolving conflicts, rerunning affected tests plus the full authenticated journey, and pushing/updating PR 57. Merging origin/main c0bfc78e. Preserve canonical main snapshot 0008 and Billing migration 0014; scheduling migration moved to 0015 at journal index 9 with union snapshot 0009. Conflict-resolution review clean. Fresh, legacy-upgrade and current-main-upgrade tests included; focused ten-file group: 114 passed. Refresh dependencies from frozen lockfile. Full journey will include live Relay using the previously authorized existing OpenAI key, plus synthetic external Publishing prerequisites. No production database or social publication actions authorized.

Main reconciliation complete: merged c0bfc78e, preserved main snapshot 0008/pilot-storage migration0014, appended scheduling0015/snapshot0009. Affected group114 passed; Chat/Billing/media58 passed with native cases rerun separately; native scheduling2 passed; native Billing/Creative group29 passed (two PGlite-incompatible native-only cases skipped there and executed natively). Full browser journey15 passed including live Relay, zero browser errors; anonymous journey passed. Ten migrations, current-main upgrade, source attribution and owned cleanup verified. Evidence: /Users/mf/.codex/verification/slowlane/20261030-pr57-main-reconciliation/. User has authorized the ensuing branch push and PR57 results update.
