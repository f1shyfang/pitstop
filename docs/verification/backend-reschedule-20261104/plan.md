# Rescheduling continuation playbook

Goal: merge PR66 after current-head CI and independent runtime verification, then deliver time-only backend rescheduling with fresh author-bound approval and no executable superseded job.

## Checklist
- [x] Read operating principles and recover current source/specs.
- [x] Frame bounded next unit and capture existing portable/native baseline.
- [x] Ground scheduling ownership and compare two independent architecture candidates.
- [x] Cross-judge and synthesize the contract before implementation.
- [x] Implement additive review-author metadata and verify migration.
- [x] Implement/test reschedule, refresh, confirmation and cancellation lifecycle.
- [x] Independently verify native races, final types/lint and source/evidence review.
- [x] Publish reviewable next increment with remaining acceptance gaps (draft PR67; canonical CI pending).

## Contract and rationale

Use candidate B and the corrections in judgment.md. Both candidates and the independent judge are gpt-6.1-sol; this is independent perspective/effort variation, not provider diversity. Scores were9/10 each. Prefer B's explicit state contract; graft A's manual-only and execution-evidence exclusions. No general proposal system or JSON command receipt becomes an authority store.

The new POST placements/reschedule/review command immediately retires a pristine scheduled job and returns a new unapproved draft revision. Existing confirm gives fresh approval and creates the replacement job. The original creator remains unchanged; immutable snapshot metadata reviewAuthorUserId/review_author_user_id binds the reviewing actor. The additive nullable migration backfills only revision1, with legacy creator fallback only for null revision1. Null higher revisions fail closed.

The public reschedule composition is opt-in through PUBLISHING_RESCHEDULE_ENABLED=true. Default is disabled. This is one rollout guard, not a general flag system: apply migration and deploy author-aware confirm everywhere before enabling it. Once higher drafts exist, rollback must preserve author-aware confirm/cancel or fail closed. No deployment/migration against a live DB is included. Direct service tests exercise the state machine; composition tests prove the guard and fresh current authorization.

Shared history classification must inspect every job and reject execution evidence, including independent job-linked publishing_evidence_inbox rows, operation headers, attempts, allowance reservations and settlements. Only exactly proved pristine rescheduled_before_claim historical jobs are allowed. Repeat reschedules, pending-draft refresh/cancel, stale commands, author changes, expiry, dependency changes and rollback are required cases. Keep truthful state-only audit metadata unless an explicit need justifies widening it. Retention changes remain caller-transaction atomic; no provider actions are performed.

## Done predicate and rigor

A configured authorized caller can reschedule→review→confirm repeatedly, or cancel/refresh the pending review, without modifying old immutable intent, granting another actor's approval, retaining an executable old job, or leaking retention after a failed transaction. Existing cancellation and scheduling remain valid. New behavior has red/green portable tests, canonical isolated migration evidence, native observed contention for both claim/reschedule lock winners, final types/lint, and independent review. Real Clerk/browser/provider acceptance remains explicitly separate.

Rigor is high because this changes approval authority and job execution eligibility. Expected scope is one additive column/migration, one application-owned state machine change, one route and its tests. Reassess if scope exceeds roughly75minutes. Original checkout remains untouched. Work is isolated on MichaelF/publishing-reschedule-20261104 from PR66 head; rebase onto its confirmed main merge before publication. PR66 merged as 89d5a92b after repairing its expired test clock fixture and passing all CI checks.

## Ownership

Implementation worker owns Publishing scheduling application/contracts/composition/handler/new route, schema and generated migration metadata, focused portable/route/migration tests and necessary fixture migration lists. Native worker owns scheduling.postgres.integration.test.ts and infrastructure/review-author-migration.test.ts in another worktree. Root owns this plan, decision trail, integration and final verification. One actor at a time owns the isolated native database.

## Baseline

PR66 product portable161 and native6 passed, plus independent current-head focused33/native6. Generation on this untouched baseline reports No schema changes, nothing to migrate; /tmp/reschedule-baseline-schema-20261104.log. Use direct Node24.22.2 binaries and existing dependency links; do not run pnpm installation. Typegen uses a syntactic closed-port loopback DATABASE_URL, not production configuration.
