# Candidate B: invalidate into a revision-bound draft

## Problem and grounding
PR66's `application/scheduling.ts` already owns immutable snapshots, exact approval, job creation, cancellation and replay. It authorizes confirmation with `placement.createdBy`; that is correct for revision 1, but incorrect when another member reschedules. `claimJob` accepts ready/waiting/expired-leased jobs under the workspace lock. Merely changing placement state cannot disable the old ready job. The smallest honest increment follows the domain spec's explicit unapproved-draft transition, adds durable per-review authorship, and extends the existing confirm command rather than inventing a second approval system.

## Usage — write this contract first
These are proposed application call sites, not evidence that a UI exists:
```ts
// Calendar "Change time and review": old schedule stops when this commits.
const review = await reviewPlacementReschedule(workspaceId, {
  requestKey: crypto.randomUUID(), placementId, expectedRevision: 1,
  localDateTime: '2026-11-10T10:30', timeZone: 'Australia/Sydney',
});
// Show review.snapshot and review.expiresAt; obtain explicit fresh consent.
await confirmPlacement(workspaceId, {
  requestKey: crypto.randomUUID(), placementId: review.placementId,
  expectedRevision: review.revision, reviewDigest: review.digest,
});
// An expired/rejected reschedule stays draft; selecting another time refreshes it.
const refreshed = await reviewPlacementReschedule(workspaceId, {
  requestKey: crypto.randomUUID(), placementId, expectedRevision: review.revision,
  localDateTime: '2026-11-11T11:00', timeZone: 'Australia/Sydney',
});
```
The review response is explicitly unapproved and state `draft`; it is never a promise of publication. Cancelling a revised draft uses the existing cancel command with its current revision. No remote cancellation is promised.

## Shape and type sketch
```ts
type PlacementRescheduleReviewRequest = {
  requestKey: string; placementId: string; expectedRevision: number;
  localDateTime: string; timeZone: string; chosenOffset?: string;
};
type PlacementRescheduleReviewResult = PlacementReviewResult & { state: 'draft' };
// Existing confirm and cancel DTOs remain unchanged.
interface SchedulingService {
  reviewReschedule(tx: AppTx, context: WorkspaceContext,
    input: PlacementRescheduleReviewRequest): Promise<PlacementRescheduleReviewResult>;
  // Existing review / confirm / cancel signatures remain.
}
// Private branded evidence, constructed only after all rows are checked:
type PristinePublishJob = Readonly<{ id: string; revision: number; digest: string }>;
type SafePlacementJobs = Readonly<{
  current: PristinePublishJob | null; historical: readonly string[];
}>;
// Private scheduling.ts functions; no public repository bypass.
function inspectPlacementJobs(/* locked rows + snapshots + approvals + placement */): SafePlacementJobs {
  throw new Error('not implemented');
}
```
The public surface adds one operation with one time-only input. Callers cannot change account/media/caption or supply trusted author/base-job metadata. Existing confirm hides revalidation, retention, approval and new job creation. This is a deep module with the existing three-file composition → application → owner-port path; no generic orchestration framework.

## Stored structure and authority
Add nullable `review_author_user_id` FK to `publishing_placement_snapshots`; populate it from the authenticated context for all newly created review snapshots, including initial reviews. Backfill existing revision-1 rows from their placement creator. Leave any unexpected higher historic revision null: fail closed rather than inventing its reviewer. `createdBy` remains original creation attribution. The column is snapshot metadata, not part of the public content snapshot/hash; it is immutable with that row. Confirmation checks this field, with creator fallback permitted only for legacy revision 1. It never reads authority from `draftPayload`, request data, or `publishing_reviews` (which remains approved-only).

No schema-free receipt trick is chosen: commands currently promise idempotent JSON responses, not durable indexed review-author authority. A private typed receipt could supply that authority, but introduces a second interpretation and retention contract for a generic JSON record. One explicit nullable column is smaller to understand and audit.

## Transaction and state transitions
1. All entrypoints require current member through `withWorkspaceMutation`; workspace lock precedes placement lock. Authenticate even on replay. Compute command digest from actor, kind `reschedule-review`, and canonical input; reject reused keys with different intent.
2. Replay exact prior response without repeating transitions. Otherwise lock workspace-scoped placement, require expected current revision, and require either `scheduled` or a reschedule-created `draft` (revision >1 with nonnull review author and safe earlier reschedule history). Initial drafts and cancelled/dispatching/unknown/terminal placements are outside this endpoint.
3. Read immutable current snapshot and all placement jobs ordered by ID with `FOR UPDATE`; load matching snapshot and approval evidence for job revisions. Lock retention rows in revision order after jobs. Existing producer locks then follow the established account/campaign/Billing/Creative order. Workspace lock serializes same-workspace writers and worker claims.
4. Validate job history by the exact policy below; a scheduled placement has exactly one pristine current job, and a revised draft has none. Before any writes, choose the new zoned instant using existing time helpers and validate its future window.
5. Build a new snapshot from the current immutable content, changing only instant/zone/offset. Revalidate current account source version, entitlement, exact Creative/provenance/disclosures and approved campaign references using the same checks as confirm. If dependencies changed, fail and leave the old schedule untouched; the user must use a fresh full placement review to change content.
6. For scheduled input, CAS the exact current job to `complete`, reason `rescheduled_before_claim`; release only that revision's distribution retention through Creative. Terminal status fences `claimJob`; retain zero attempts/fence as evidence it was never claimed. CAS predicates repeat ID/workspace/revision/digest/status/attempts/fence/lease/effect checks and require one returned row.
7. Release the prior revision's review hold if present, insert immutable revision n+1 with context-derived review author and 15-minute review expiry, and insert its review retention. Set placement `draft`, currentRevision n+1, approvedDigest null, reason `reschedule_requires_approval`. Do not insert an approval or job. Keep original attribution and historic approvals.
8. Recheck DB time and new expiry/window after owner-port work. Persist command response and audit old/new revision and old job ID. Any failure rolls the entire supplied transaction back, including retention changes.
9. Existing confirm obtains author from the current immutable review row; author must still be a member. It checks current draft/revision, exact digest, unexpired snapshot AND unreleased live hold, dependency validity, and safe history/no active current job. Then its existing atomic approval/retain/ready-job/state transition applies, with new job initiator = confirming author. It never restores the old approval.

## Exact job/history policy
For a scheduled revision n: exactly one `publish` job for n matching placement approvedDigest and recomputed immutable snapshot digest; status ready, attempts=0, fence=0, leaseUntil=null, effectStartedAt=null. Require an existing approval row for n with the same digest. Every other job must satisfy the historical rule; reject additional current/unknown-kind/nullable-revision jobs.

A historical job is only `publish`, revision < currentRevision, status `complete`, reason exactly `rescheduled_before_claim`, attempts=0, fence=0, leaseUntil=null, effectStartedAt=null, with a matching immutable snapshot and approved review digest. Never accept arbitrary `complete` jobs or merely filter for the current revision. Revisions with no job are legitimate unapproved superseded drafts; they do not need fabricated approvals.

A revised draft must have no job at its current revision and at least one proven historical rescheduled job. This evidence prevents treating legacy unknown draft state as this new workflow. A failed claim, waiting job, nonzero fence, or effect marker is too late, even when no network call is known to have happened. Do not reset attempts/fences or manufacture provider outcomes.

## Replay, expiration, cancellation, repeats and retention
- Expiry releases review holds through existing expiry logic; it does not resurrect the old schedule or approve a draft. Refresh uses a new request key and expected current revision, creating n+1 from the immutable prior snapshot.
- Replaying an expired/superseded review returns its original response/expiry; confirm rejects it against live state. Replaying an old successful confirm returns its historic result without changing the now-current revision, as current idempotency semantics already do.
- Cancel scheduled revision: use the shared history classifier, require exactly one pristine current job, terminalize only it as `cancelled_by_member`, release its distribution retention, and cancel placement atomically. This fixes the singleton-job assumption without weakening claim protection.
- Cancel revised draft: require proven safe reschedule history and no current job; release the current review hold and cancel placement, without calling Creative distribution release for an unconfirmed revision. Initial draft cancel behavior remains unchanged.
- Repeat scheduled→draft→scheduled→draft accumulates immutable snapshots, approvals only for confirmed revisions, and terminal pristine old jobs. Draft→draft refresh releases prior review hold but never double-releases distribution retention. CurrentRevision CAS resolves competing editors; only the winning revision's author can confirm it.
- Unconfirmed draft review holds expire in 15 minutes; confirmed revisions convert to existing distribution retention; reschedule/cancel releases the prior confirmed retention exactly once under the transaction. No external media deletion, provider request, billing settlement, or remote cancellation belongs in this increment.

## Alternatives considered and decision
**Selected: immediate invalidation into draft plus snapshot authorship.** It matches the domain spec and reuses one confirm API. We accept loss of the original schedule when a review commits in exchange for no silently active obsolete approval and a small state model. Product copy must say the old schedule stops now.

**Structurally distinct: nonactivating proposal table.** Keep the original schedule active; append proposal rows binding author/baseRevision/baseJob/digest, preview the new snapshot, then atomically retire old job and promote proposal on separate confirmation. This hides more transactional work behind the same two-click UX but adds a second revision lifecycle and races with the original job firing during review. It needs explicit proposal-vs-active DTOs, proposal expiry/retention and cancellation invalidation; spec wording must be amended. Prefer it only if preserving the old schedule through abandoned review is a product requirement.

Neither option changes provider adapters. Independent candidate B uses the same OpenAI model family as the other candidate; this is not provider diversity.

## Exact file ownership and first implementation slice
Root implementation owns these edits under `/Users/mf/dev/fastlane-backend-20261104/`:
- `apps/web/src/modules/publishing/{scheduling-contracts.ts,scheduling-composition.ts}`: new time-only DTO and authenticated entrypoint.
- `apps/web/src/modules/publishing/application/scheduling.ts`: shared private history classifier, reschedule transition, revised author check and cancellation branches; retain single ownership of scheduling policy.
- `apps/web/src/modules/publishing/infrastructure/schema.ts`, `apps/web/drizzle/0016_publishing_review_authors.sql`, and generated `apps/web/drizzle/meta/{_journal.json,0016_snapshot.json}`: additive author column/backfill/FK and migration metadata.
- `apps/web/src/modules/publishing/presentation/scheduling-handlers.ts`, `apps/web/src/app/api/publishing/workspaces/[workspaceId]/placements/reschedule/review/route.ts`: strict request parse and existing mutation/identity route envelope.
- `apps/web/src/modules/publishing/application/{scheduling.test.ts,scheduling.postgres.integration.test.ts}` and `presentation/scheduling-reschedule-route.test.ts`: focused behavioral, race and boundary evidence.
- `apps/web/src/modules/publishing/infrastructure/{route-inventory.test.ts,bound-routes.integration.test.ts}`: include the new route; update schema fixtures if their current setup explicitly enumerates snapshot columns/migrations.
- `docs/slowlane/domains/publishing/{tech-spec.md,implementation-plan.md}` and `docs/slowlane/feature-planning/publishing/{technical-spec.md,implementation-plan.md}`: record endpoint spelling, eager invalidation, author binding and native verification evidence.
First build the migration and the private history classifier, then implement the new command against their fixed contract.

## Proof obligations / acceptance
1. Existing review/confirm/cancel tests remain green; legacy revision-1 confirmation remains creator-bound. Forged draft JSON, forged author fields, actor-switch key reuse and another member's confirm cannot acquire authority.
2. A committed reschedule leaves no executable old job, no active approval pointer, no distribution retention for old revision, and exactly one live new review hold. A rollback after each write leaves the original schedule/job/retention intact.
3. Expiry, stale revisions/digests, membership loss, account/campaign/media provenance changes and final-time expiry all reject confirm without a job/approval/retain leak.
4. Scheduled→review→confirm→review→confirm→cancel and scheduled→review→refresh→cancel work with correct historic jobs and retention counts. Complete-but-claimed/effectful/unknown-kind/nullable-revision history fails closed.
5. Isolated native PostgreSQL connections/barriers prove claim-vs-reschedule and claim-vs-cancel: first workspace-lock winner determines success; reschedule/cancel-first means old claim returns null, claim-first means 409 with no new revision. Concurrent reschedule or confirm/cancel produces one winner.
6. Route tests prove current member authorization, strict time-only schema, tenant isolation and correct 409/422 envelopes. Native DB unavailability is reported as a verification gap; no skipped test is represented as a pass. No live provider acceptance is claimed.
