# Independent reschedule design judgment

Verdict: bounded implementation GO after adopting the consolidated contract and corrections below. Choose B as the implementation base; graft A's explicit manual-placement boundary and conservative execution-history guards. This is same-model-family independent judgment, not provider diversity. Repository inspected read-only; this judgment is design approval, not implemented-behavior acceptance.

## Scores

Rubric: 0 missing, 1 partial, 2 explicit and viable.

| Criterion | A | B |
|---|---:|---:|
| Server-bound author, exact approval, preserved creator/history | 2 | 2 |
| No duplicate/late delivery; atomic state/retention/audit | 2 | 1 |
| Expiry/dependencies/replay/repeats/cancel coherence | 2 | 2 |
| Small domain-owned API and maintainable change | 1 | 2 |
| Executable portable/native proof and bounded scope | 2 | 2 |
| Total | 9/10 | 9/10 |

B is the clearer base: one reschedule review command, ordinary confirm, explicit revised draft identity, and straightforward history classification. Its missing automation/execution-history exclusion costs one safety point. A provides stronger explicit fences, but its larger helper/test/locking prescription risks widening the increment unnecessarily. Do not introduce exported evidence brands, a proposal subsystem, generic workflow abstractions, or new execution/settlement behavior. Small private helpers and bounded EXISTS queries suffice.

## Consolidated contract

Use B's names consistently:

- Request: `PlacementRescheduleReviewRequest = { requestKey, placementId, expectedRevision, localDateTime, timeZone, chosenOffset? }`.
- Result: `PlacementRescheduleReviewResult = PlacementReviewResult & { state: "draft" }`.
- Composition: `reviewPlacementReschedule(workspaceId, input)`.
- Application: `createSchedulingService(...).reviewReschedule(tx, context, input)`.
- Route: POST `/api/publishing/workspaces/[workspaceId]/placements/reschedule/review`, strict time-only body; ordinary confirm/cancel DTOs unchanged.
- Snapshot SQL column: nullable `review_author_user_id uuid REFERENCES users(id)`; Drizzle property `reviewAuthorUserId`. Populate authenticated actor on every new initial/reschedule snapshot. Keep it outside the content hash and do not rewrite it. Preserve placement `createdBy` and approved-only `publishing_reviews`.
- Job retirement: `status="complete"`, `reason="rescheduled_before_claim"`, unchanged zero attempts/fence. Placement becomes `draft`, `approvedDigest=null`, `currentRevision=n+1`, `reason="reschedule_requires_approval"`.

Reschedule commits immediate invalidation of the old schedule. Its response is a new unapproved revision; the caller must render the returned full snapshot and obtain explicit consent before ordinary confirm. Refresh accepts only a proven reschedule-created current draft; cancellation can discard that draft. No mutation to content/account/media/provider options is accepted. A new actor can refresh to become the next revision's author; original creator cannot approve another actor's revision.

## Required corrections before implementation

1. **Nullable legacy migration is not sufficient rollout protection.** Backfill only revision 1 by workspace/placement join to creator; leave unexpected higher revisions null. New confirm may fall back to creator only for null revision 1; null higher revisions fail closed. Never add a default actor or silently fill higher revisions. Apply the additive migration before the new application. Enable reschedule only after all serving command instances run author-aware confirm; old code still checks `createdBy` and could wrongly confirm a colleague's higher revision. After higher drafts exist, rollback must retain author-aware confirm/cancel or fail closed for them. No production migration/deployment is part of this local increment; record that rollout constraint explicitly rather than inventing a general feature-flag system. Test both backfilled and null legacy cases and populated-author precedence on revision 1.

2. **Manual-only boundary and execution evidence.** Require `automationRequested === false` for reschedule/revised-draft workflow. Check every workspace-scoped placement job, including null/future/unknown-kind jobs. Current scheduled work must have exactly one pristine current publish job; historic jobs must match lower revision snapshot plus approval and have only the exact reschedule terminal reason, zero attempts/fence, no lease/effect. Pending drafts have no current job and at least one proven retired historical job. Reject any placement operation header, publishing attempt, allowance reservation or settlement, irrespective of its terminal label: this increment does not settle execution history. Also reject job-linked `publishing_evidence_inbox` rows for those jobs. A's statement that operation headers cover all evidence is incorrect: the actual evidence inbox has only workspace/job binding and no required operation-header relation. These are bounded fail-closed existence guards, not new processing logic. Apply the common history policy to revised confirm and scheduled/pending cancellation without weakening existing pre-claim checks.

3. **Audit/schema and HTTP contracts must match the real code.** Both candidates request old/new revision and job metadata, but current `publishing.placement.changed` registration and Zod schema allow only state. Either keep truthful existing state-only audit for the minimal increment, or explicitly extend both audit metadata definitions and tests with bounded IDs/revisions. Add `infrastructure/audit.ts` to ownership if choosing the richer event; do not append undeclared metadata. B's proposed 422 assertion is inconsistent with existing Publishing validation mapping: preserve current 400 validation / 409 conflict behavior unless separately changing that contract with evidence.

4. **Retention and producer validation remain exact.** A new temporary hold and old durable release are one transaction: no committed gap regardless of statement order. Refresh releases only the superseded temporary hold; pending cancel does not call durable distribution release for an unconfirmed revision. Scheduled cancel/reschedule releases only the exact confirmed media/version/revision. Validate time with final DB time after producer work, exact current account/source version, entitlement, Creative immutability/provenance/disclosures and approved Planning campaign/version/account membership. Do not infer that extracting current confirm validation automatically covers campaign account membership: confirm currently checks campaign version/brief but initial review separately checks account inclusion. Preserve missing-storage cancellation. Producer failure rolls back old-job retirement, all holds, revision changes, command and audit together.

## Proof gate and implementation boundary

One application owner implements migration/schema, command/confirm/cancel classifier and DTO/composition/route; tests may have disjoint ownership only with explicit file leases. Keep reschedule/confirm/cancel under fresh member authorization and workspace-first transaction before replay. Lock placement, jobs in stable order and relevant retention rows; owner calls reuse supplied AppTx. No need to lock every historical immutable snapshot simply to read it.

Portable red/green tests must prove another member's authorship, forged author/content rejection, legacy fallback boundaries, manual-only exclusion, unsafe current/historical/evidence rows, scheduled→draft with no new approval/job, refresh/expiry/cancel, repeated scheduled revisions, replay after supersession/expiry/cancel, changed intent/actor, exact retention accounting, and rollback after a real write. Include existing cancellation and storage-unavailable regressions. Do not claim mocked membership is live authorization evidence.

Native tests must use independent connections and observed PostgreSQL lock waits, a claim clock at/after scheduledAt, actual Date API, and both claim/reschedule winners. Include a competing revision change/confirm-cancel winner case. Existing six native tests stay green. Apply canonical migration to an isolated native DB and test legacy backfill/null higher rows. Review the generated migration/journal/snapshot artifacts rather than assuming their names/content. Whole affected portable suites and route typegen/tsc must pass. No live provider, dispatch runner, production migration, UI or full-backend completion follows.

The two designs have no reason to preserve the old schedule while review is pending: that is a distinct proposal product and out of scope. Proceed with the destructive transition only, with explicit caller semantics and the corrections above fixed in the implementation contract before code.
