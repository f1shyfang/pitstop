# Candidate A: retire the old schedule into an explicitly authored review

## Problem
Rescheduling changes approved immutable intent. Select the specification's destructive transition: the first successful reschedule immediately retires the old ready job and returns an unapproved review draft. The new time becomes executable only after ordinary exact-digest confirmation. Original `createdBy` stays historical ownership; each immutable snapshot carries its own review author. Scope: manual time-only rescheduling, repeat review, cancellation of its pending drafts, deterministic and native concurrency evidence. No provider calls, worker runner, retries, live publishing, UI, or deployment.

## Usage (caller's view)
```ts
// Existing member changes an active schedule; the old schedule stops at this commit.
const review = await reschedulePlacement(workspaceId, {
  requestKey: uuid(), placementId, expectedRevision: 1,
  localDateTime: '2026-11-09T10:30', timeZone: 'Australia/Sydney',
}); // { placementId, revision: 2, state: 'draft', digest, expiresAt, snapshot, accountLabel }
// Render the entire returned snapshot and obtain explicit approval from this actor.
await confirmPlacement(workspaceId, {
  requestKey: uuid(), placementId, expectedRevision: review.revision,
  reviewDigest: review.digest,
}); // existing scheduled result; fresh ready job, fresh reviewer/initiator

// Abandoned or expired review: re-review creates revision 3, never revives revision 1.
const replacement = await reschedulePlacement(workspaceId, {
  requestKey: uuid(), placementId, expectedRevision: review.revision,
  localDateTime: '2026-11-10T10:30', timeZone: 'Australia/Sydney',
});
// Or discard the pending reschedule without requiring Creative storage availability.
await cancelPlacement(workspaceId, {
  requestKey: uuid(), placementId, expectedRevision: replacement.revision,
}); // cancelled; no scheduled job survives
```
The request key identifies an operation, not permission. Repeating an identical request returns its historical response; it never refreshes its expiration or changes current placement state. A stale review response must not be presented as a current executable schedule.

## Shape
```ts
// Boundary DTO; route rejects unknown fields, including author/content/provider changes.
type PlacementRescheduleRequest = {
  requestKey: string; placementId: string; expectedRevision: number;
  localDateTime: string; timeZone: string; chosenOffset?: string;
};
type PlacementRescheduleResult = PlacementReviewResult & { state: 'draft' };
// Private domain shapes, created only after DB validation; no runtime exports.
type RetiredBeforeClaim = Readonly<{ jobId: string; revision: number; digest: string }>;
type RescheduleSource =
  | { kind: 'scheduled'; snapshot: PlacementSnapshot; activeJob: PristinePublishJob }
  | { kind: 'review'; snapshot: PlacementSnapshot; activeJob: null };
// On createSchedulingService; supplied AppTx already holds the workspace lock.
reschedule(tx: AppTx, context: WorkspaceContext,
  input: PlacementRescheduleRequest): Promise<PlacementRescheduleResult>;
// Private helpers remain in application/scheduling.ts, not a pass-through module chain.
loadSafeScheduleHistory(tx, context, placement): Promise<RescheduleSource>;
validateReviewedSnapshot(tx, context, snapshot): Promise<void>; // shared confirm checks
```
Add `publishing_placement_snapshots.review_author_id uuid REFERENCES users(id)` as immutable server-written metadata, outside the publication snapshot digest. Backfill revision-1 rows from placement.createdBy; leave unprovable legacy higher revisions null and reject them. New review and reschedule both populate it. Confirm requires that author; legacy null revision-1 rows may use createdBy during rollout, higher revisions never do. Keep `publishing_reviews` strictly approved records. Neither mutable draftPayload nor caller-supplied actor fields grant authority.

The one new command hides history classification, fresh review validation, retention exchange, CAS, and replay. Caller still performs the necessary human review/confirm step. Existing review/confirm request/result shapes remain unchanged. Consolidate snapshot revalidation and safe job classification into private helpers in their current owning application file, per boundary-discipline, single-source-of-truth, and minimize-reader-load.

## Transitions and locks
1. Composition obtains current actor and `withWorkspaceMutation(..., 'member')`; no nested transactions. Under workspace lock check command replay (actor + kind + canonical input), then lock placement, its snapshots/reviews, jobs ordered by ID, and retention rows. Dependency owner calls reuse AppTx and existing lock order. This serializes the genuinely shared placement with worker claims and competing member commands.
2. Require expectedRevision, manual placement (`automationRequested=false`), valid immutable source, and either `scheduled` or a pending reschedule draft. Do not broaden to initial drafts, cancelled/failed/attention/published states, automated placements, waiting jobs, or safe-retry paths. Pending reschedule draft is `state=draft`, revision>1, approvedDigest=null, valid author-bearing snapshot, and only safely retired historical jobs.
3. For scheduled source verify placement digest, current snapshot digest, approved review digest, and exactly one current pristine publish job. Validate every historical job with the predicate below. For pending source require zero current/future jobs and the same safe historical predicate.
4. Clone content/account/media/mode/campaign from the stored snapshot; replace only resolved time, timezone and chosen offset. Validate DST ambiguity, future/window limits, full snapshot policy, current account/source version, entitlement, immutable Creative media/provenance/disclosures, and approved Planning campaign/version/account coverage. Fail if source dependencies changed; time-only rescheduling cannot repair other intent changes.
5. Insert revision N+1 immutable snapshot with new digest, current actor review author, 15-minute review expiry, and matching temporary review retention. No approval row or new publish job yet.
6. In the same transaction retire the old current job by CAS, release its exact Creative revision retention, release any superseded temporary review hold, then set placement to draft/currentRevision=N+1/approvedDigest=null/reason=null. Record result and audit with old/new revision and explicit unapproved state. Any failure rolls back the entire transition, including releases.
7. Existing confirm checks the per-snapshot author and current membership, exact revision/digest, active hold/expiry, current dependencies, and final database time after dependency work. It alone inserts approval, retains new Creative revision, inserts unique revision publish job, marks scheduled, and releases temporary hold. New job initiator is confirmer. The old approval is historical only.

## Exact old-job fence and history
A current job is eligible only when jobKind=publish, status=ready, attempts=0, fence=0, leaseUntil/effectStartedAt=null, revision=currentRevision, and digest equals the current approved snapshot. Its conditional UPDATE repeats these predicates (including revision/digest), sets status=complete and reason=`rescheduled_before_claim`, and must return exactly one row. Keep fence=0: increasing it would erase the simple proof that this job was never claimed. Complete status fences future claim; claim's workspace lock makes pre-read/claim races serial.

Every historical job must have a nonnull lower revision, exact corresponding immutable snapshot and approved review digest, jobKind=publish, status=complete, reason=`rescheduled_before_claim`, attempts=0, fence=0, leaseUntil/effectStartedAt=null. Reject all other historical work, duplicate revision jobs, future revisions, null legacy bindings, missing snapshots/reviews, and any claimed/effectful/ambiguous row even if terminal. Gaps are legitimate when pending drafts were superseded without confirmation. Fail closed on any operation header, attempt, allowance reservation, or settlement for this placement; such execution history is beyond this pre-dispatch increment. Operation observations and evidence are covered by their operation headers. This classifier is shared by reschedule and cancel; do not merely filter current jobs and ignore history.

## Expiration, repeats, replay and cancellation
- Expiration releases only the temporary review hold. Placement remains unapproved draft; it never restores an old job or approval. Same-key replay returns the expired original review; a fresh key/current revision creates a fresh next revision and hold after full validation.
- Any member can request a fresh pending review, thereby becoming that new revision's author. Competing requests with the same expected revision have one winner. Only that winner's actor can confirm; the original creator cannot confirm their colleague's review. Superseded author cannot confirm even before their old expiry.
- Cancel scheduled: require one current pristine job plus safely retired history, then use existing complete/cancelled_by_member transition and exact current retention release. Cancel pending reschedule: require no current jobs, safely retired history, release its temporary hold, mark cancelled without inserting an approval/job. Keep initial draft cancellation behavior unchanged. Both paths work without configured Creative object storage using the existing release owner adapter.
- Cancel/confirm/reschedule/claim use workspace-first locking. Cancelled remains terminal; stale reschedule/confirm cannot revive it. Same command replay is actor-bound and writes no new audit, approval, job or retention. Reuse with changed actor/kind/input conflicts.
- Retention continuity: the new temporary hold exists before release of old durable retention, atomically. Confirmation replaces temporary with durable retention; superseding/cancel/expiry releases only their own revision. Never release execution retention for any unsafe history.

## Alternatives considered and decision
**Chosen: explicit review author plus destructive revision.** It matches the existing domain route semantics and uses one new command plus ordinary confirm. We accept one narrow migration in exchange for a direct, indexed, immutable source of authority and no extra public confirmation token. Schema metadata makes the nearest example correct for future contributors.

**Alternative: non-destructive per-actor proposals persisted as private command receipts.** Leave the old scheduled revision live while each review command stores a server-only `{kind, actorId, baseRevision, proposalDigest, expiresAt, snapshot}` envelope in publishing_commands; confirm loads the caller-referenced command key, proves actor/base/digest, and only then fences old job and installs the next approved revision. No authority comes from the request. This offers actor-local proposals before merge and can avoid a migration, but callers must understand that old publication can still happen while reviewing. It requires dedicated proposal confirm, receipt parsing/versioning, hold identification distinct from placement revision, and a clear proposal-vs-active response shape. Existing `(workspace, placement, revision)` temporary holds cannot represent simultaneous actor proposals without extra state or serialization. A destructive receipt variant also needs a new authority reference or JSON scan to connect generic confirm to the right immutable author. It loses interface depth and spec alignment for this bounded increment; a future proposal subsystem should receive explicit schema support.

## Proof obligations and tests
- PGlite: scheduled→draft has no new approval/job; ordinary confirm creates exactly one of each; different member author's confirm succeeds and original creator's fails; revision-1 author behavior stays intact.
- Parameterized unsafe current AND historic rows: waiting/leased/complete-with-other-reason, attempts/fence>0, lease/effect marker, digest/revision mismatch, legacy nulls, missing review, operation/attempt/reservation/settlement history all refuse without writes.
- Repeat scheduled→review→confirm→review→confirm→cancel and review→review→expiry→refresh; mixed actors; stale expected revisions; same-key replay after supersede/expiry/cancel; mismatched keys and transaction rollback on Creative release/retain errors.
- Assert old retention release/new temporary hold atomicity, final expiry/schedule-window recheck, changed account/media/disclosure/campaign/entitlement rejection, tenant isolation and removed-member denial. Test cancel still works with storage configuration absent.
- Native PostgreSQL independent-connection barriers: reschedule vs claim, confirm vs cancel, two reschedules, and duplicate command. If claim wins, no draft/job/retention mutation; if reschedule wins, old claim returns null; one current actionable job at most. PGlite is not concurrency proof.
- Bound route: strict body rejects content/actor injection, wrong workspace and nonmember denied, returned state explicitly draft; route inventory and whole-web typecheck/build. No test requests a real provider or claims live acceptance.

## Exact implementation ownership / next step
One worker can own the whole bounded increment; no shared-state writer split. Paths below are relative to `/Users/mf/dev/fastlane-backend-20261104/`:
- `apps/web/src/modules/publishing/application/scheduling.ts`: command, private classifier/revalidation helpers, per-revision confirm author, pending/scheduled cancel.
- `apps/web/src/modules/publishing/scheduling-contracts.ts`, `scheduling-composition.ts`, `presentation/scheduling-handlers.ts`: DTO, member-authorized binding, strict parser.
- `apps/web/src/app/api/publishing/workspaces/[workspaceId]/placements/reschedule/route.ts`: existing identityRoute/guardMutation pattern.
- `apps/web/src/modules/publishing/infrastructure/schema.ts`; `apps/web/drizzle/0016_publishing_review_authors.sql`; `apps/web/drizzle/meta/_journal.json`: one additive author column/FK/backfill/journal entry; no production migration execution.
- `apps/web/src/modules/publishing/application/scheduling.test.ts`, `scheduling.postgres.integration.test.ts`; `presentation/scheduling-reschedule-route.test.ts`; `infrastructure/route-inventory.test.ts`; `apps/web/src/lib/db/migrations.test.ts`: behavior, native races, bound route and integrated migration assertions.
- Update `docs/slowlane/domains/publishing/tech-spec.md` only to document pending reschedule cancel/refresh and author metadata; keep provider execution backlog explicit.
Start with author migration + the scheduled→unapproved revision test, then implement the single command and broaden the same state-owner checks. Synthesis is the orchestrator's responsibility; this is one independent same-model candidate, not provider diversity.
