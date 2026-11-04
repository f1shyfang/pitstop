# Candidate A: one atomic repository command for saved-only draft edits

Design artifact only. Grounded against `/Users/mf/dev/fastlane-reschedule-20261104` at supplied `edfd3fec`; no repository changes, provider calls, database mutations, or implementation are proposed as completed evidence. Scope: the next 45–75 minute backend checkpoint after PR67, not the entire draft/media roadmap.

## Problem and source constraints

Add `PATCH /api/publishing/workspaces/[workspaceId]/drafts/[draftId]` for a member to replace the caption on a genuinely unscheduled, unlinked saved draft. Existing POST supports a saved-only caption plus null media references (`presentation/handlers.ts:118`, `composition.ts:515`, `infrastructure/repository.ts:396`). Keep that capability usable with all providers unconfigured. Do not attach media, schedule, dispatch, introduce schema, change UI, or rewrite POST idempotency.

A placement whose `state` is `draft` is not necessarily editable: scheduling review creates a revision-1 draft plus immutable snapshot and temporary retention (`application/scheduling.ts:550` onward), while PR67 reschedule returns the same placement to draft with `reason=reschedule_requires_approval` and a new immutable snapshot (`application/scheduling.ts:610–865`). No generic content edit may touch either. `approvedDigest`, `automationRequested`, `reason`, and the placement's historical relations must all participate in eligibility. Retention expiry or release never makes a reviewed placement editable again.

Current auth is already suitable: `withWorkspaceMutation` calls Identity's transaction helper, locks the workspace first, then checks the actor's current membership inside that transaction (`lib/auth/workspace.ts:15–90`). Scheduling has a durable workspace-wide command-key table and actor/kind/intent digest (`application/scheduling.ts:74–116`, `infrastructure/schema.ts:588–602`). Placement creation instead stores its creation request identity on the placement row; those original fields must remain untouched.

## Usage, before types

The caller submits one command and receives the persisted saved draft. Caption is required, including `""` to clear it. Omitted null reference fields normalize to null, matching POST's convenience; any non-null value is outside this endpoint's contract.

```ts
// HTTP client: save a caption using the revision received from draft creation.
const edited = await api.patch(
  `/publishing/workspaces/${workspaceId}/drafts/${draft.id}`,
  { requestKey: crypto.randomUUID(), expectedRevision: draft.revision,
    caption: "Revised launch caption", creativeVersionId: null, mediaId: null },
);
// edited: { id, state: "draft", revision: 2, caption, creativeVersionId: null, mediaId: null }

// After a lost response, retry the identical complete command with the SAME key.
const retry = await api.patch(path, sameCommand);
// Exact same result, even after a later successful edit advanced the placement.

// Trusted server caller has the same single entry point; no preflight load/check/save.
const saved = await editDraft(workspaceId, draftId, {
  requestKey, expectedRevision: 2, caption: "", creativeVersionId: null, mediaId: null,
});
```

A fresh key plus stale revision is 409. Reusing a key for a different actor, target, expected revision or caption is 409. A member removed since the first call receives Identity's current 404 on replay. Unknown or another-workspace draft is 404. Known workspace draft with reviewed/executable/ambiguous history is 409. Malformed input is 400; bad origin is 403, content type and body limits preserve existing 415/413 behavior. `identityRoute` continues to provide `{data,meta}`; only `data` is durably replayed, while transport request IDs are fresh each request.

## Shape and explicit DTOs

```ts
// contracts.ts: narrow public data contract, not a DB row or Request object.
export type DraftEditRequest = Readonly<{
  requestKey: string;          // UUID at HTTP boundary
  expectedRevision: number;   // int 1..2_147_483_646
  caption: string;            // 0..5000 code units, preserve whitespace verbatim
  creativeVersionId: null;
  mediaId: null;
}>;
export type DraftEditResult = Readonly<{
  id: string;
  state: "draft";
  revision: number;
  caption: string;
  creativeVersionId: null;
  mediaId: null;
}>;

// composition.ts: only application-facing entry point; hides auth, tx and audit.
export async function editDraft(
  workspaceId: string,
  draftId: string,
  input: DraftEditRequest,
): Promise<DraftEditResult> { throw new Error("not implemented"); }

// repository.ts: internal domain command, not the HTTP DTO.
// Constructor already fixes workspaceId and supplied AppTx.
type SavedDraftEdit = Readonly<{
  draftId: string;
  commandKey: string;
  expectedRevision: number;
  caption: string;
  actorUserId: string;
}>;
type SavedDraftWrite = Readonly<{
  result: DraftEditResult;
  replay: boolean; // internal only; composition uses it to audit exactly once
}>;
class PublishingRepository {
  // Existing constructor and methods remain.
  async editUnscheduledDraft(input: SavedDraftEdit): Promise<SavedDraftWrite> {
    // Requires caller's member-authorized workspace mutation transaction.
    // Complete policy, history guard, receipt, revision CAS live here.
    throw new Error("not implemented");
  }
}
```

There is no `patch: Record<string,unknown>`, list of editable field names, caller-supplied digest, callback for history validation, or generic placement-update API. Null media fields disappear when adapting transport DTO to `SavedDraftEdit`; repository constructs the exact three-field saved payload itself. Per boundary-discipline, the handler validates unknown JSON and UUID path identifiers once, then passes typed values. Its schema is strict: request key UUID, bounded positive revision, required bounded caption, `z.null().default(null)` references, no additional fields. The trusted entry point has only this typed API; no second raw HTTP parser is exported.

## Ownership and module map

* `drafts/[draftId]/route.ts`: new PATCH binding using the same `identityRoute(withPublishingErrors(...guardMutation...))` convention as the existing drafts route. Read installed local Next route guide before implementing, per `apps/web/AGENTS.md`.
* `presentation/handlers.ts`: add one exact-path `draftEditHandler`, parse both UUID path values and strict body through `readJson`, then call `editDraft`. Keep collection GET/POST unchanged.
* `contracts.ts`: the two public DTOs above. They do not export storage schemas or framework types.
* `composition.ts`: require actor; enter one `withWorkspaceMutation(actor,workspaceId,"member",...)`; adapt to one repository call; append the existing `publishing.placement.changed` audit with `{state:"draft"}` only when `replay=false`; return the result. Audit uses the same supplied AppTx. Ensure action registration before callback work. No provider/capacity/Creative dependency.
* `infrastructure/repository.ts`: own this single saved-draft mutation, including command identity, receipt replay, scoped history checks, shape checks and CAS. Helpers for digest, eligible payload parsing and history query remain private. The only externally visible behavior is the deep command, not separate `load/check/save/remember` methods.

This keeps the repository near its existing createDraft owner and makes a caller that follows the nearest draft example safe. Composition owns Identity/audit adaptation exactly as it does for POST; repository owns database transition policy. Scheduling continues to own immutable reviewed content. No extraction of scheduling-private command helpers in this slice: this command has a fixed explicit normalized digest structure and namespace, so it needs no general-purpose canonicalization framework. Database tables are deliberately shared with scheduling, their command algorithms are not imported as internals.

## Atomic algorithm, history exclusion and result

Inside the already authorized transaction, with workspace lock held:

1. Build SHA-256 of a fixed, explicitly ordered normalized object `{kind:"draft-edit/v1", workspaceId, actorUserId, draftId, commandKey, expectedRevision, caption, creativeVersionId:null, mediaId:null}`. Request identity binds actor, command kind, target and full intent. Do not hash arbitrary incoming property order. UUID values normalize consistently at the handler before digesting; caption does not trim.
2. Lookup `publishing_commands` by workspace and commandKey. Equal digest: return stored `DraftEditResult` with replay=true immediately. Different digest: 409. This comes before the placement's current-revision/eligibility checks so later state cannot destroy successful replay. Authorization always comes first in composition. The command key shares scheduling's workspace-wide namespace, so a key already used for a review/confirm/reschedule/cancel conflicts rather than becoming a different command.
3. Select the placement by BOTH workspace and draft ID `FOR UPDATE`; missing =>404. Require state exactly draft, approvedDigest exactly null, automationRequested false, reason exactly null, current revision equal expectedRevision and a safe incrementable positive integer. Parse existing JSON as the exact saved-only shape `{caption:string<=5000, creativeVersionId:null, mediaId:null}`. Reject missing references, unknown payload fields, non-object payload, old linked payload or other ambiguous legacy shape with409; do not erase evidence by replacing an opaque JSON object.
4. Require no rows at ANY revision/status in `publishing_placement_snapshots`, `publishing_reviews`, `publishing_jobs`, or `publishing_review_retentions` for this workspace/placement. This directly excludes review-only, expired/released reviews, cancelled jobs and PR67 reschedule drafts. Require no placement operational evidence in `publishing_attempts`, `publishing_operation_headers`, `publishing_allowance_reservations`, `publishing_settlements`, or `publishing_feed_events` either: they indicate an ambiguous/non-pristine placement even if a legacy row lacks its expected snapshot/job. All subqueries use workspace AND placement; no status/date/revision filtering, joins that can hide incomplete histories, count pagination or history deletion. Observations/current are covered by their operation-header FK. Evidence inbox stores jobId, not placementId: an existing placement job already disqualifies the draft; do not claim that table has a job FK or that orphan unassignable evidence can be attributed to this placement. Global workspace allowance-day rows, account rows, audit history and command receipts do not disqualify a draft. Prior successful draft-edit receipts must permit subsequent revisions.
5. Perform a scoped UPDATE CAS on workspace/id/currentRevision/state and pristine placement flags, set ONLY draftPayload (exact normalized shape), currentRevision=expectedRevision+1 and updatedAt=database time, RETURNING id/revision. Recheck the no-history predicate in the same UPDATE if expressed as a single SQL eligibility expression; one private predicate owns the relation list rather than maintaining hand-synced select/update lists. No row returned =>409. The workspace lock protects supported competing writers, row lock/CAS independently prevents stale placement overwrite. Never set createdBy, createdAt, requestKey or requestDigest; never mutate state, snapshot, review, job, retention or execution evidence.
6. Construct the full `DraftEditResult` from the returned revision and normalized persisted payload, insert exactly that object into publishing_commands. Return `{result,replay:false}`. Composition appends its one audit, then transaction commits. Same caption with a NEW key is still an intentional accepted versioned edit and advances revision once; this avoids hidden no-op semantics.

No exception is caught and converted to success. A failed CAS, receipt insert, audit insert or commit aborts the entire transaction. No durable receipt for validation/conflict failures. No provider effects and no compensating rollback operation.

Important existing-contract limit: POST creation replay currently returns the existing placement's current row (`repository.ts:405–419`), not an immutable creation receipt. Editing must preserve its original requestDigest/requestKey, so replaying the original POST remains compatible and returns the same placement ID/current revision. This slice does not silently broaden itself into fixing creation receipt semantics.

## Race and rollback proof

The shared state cannot be split per actor: one draft has one authoritative caption and revision. Per separate-before-serializing-shared-state, the actors therefore submit separate commands/receipts, then serialize only the authoritative transition. Identity's existing workspace lock is already a required protocol, not a newly invented global lock. Do not add advisory locks, leases, a revision table or a nested transaction.

* Different keys, same expected revision: connection A owns workspace; B blocks there. A commits revision+1 plus receipt/audit. B rechecks current membership, finds mismatch and409; B writes nothing.
* Same key, same actor and intent: B blocks then sees A's stored result and returns it; only one increment/receipt/audit.
* Same key, different actor/target/intent: B sees a digest mismatch and409 before any target transition. Membership is still checked for B.
* A rolls back after UPDATE or after receipt insertion: B unblocks and can perform the original expected-revision edit because neither state, receipt nor audit survived. Retrying A's key then succeeds once.
* Reviewed/reschedule draft: editing cannot invalidate execution proof because any snapshot/retention/job/review evidence rejects it regardless of current state. Existing `review` creates a separate placement rather than converting a saved draft; do not invent an edit-vs-review race on one row that the current API cannot perform. Test real PR67 pending-reschedule exclusion and actual same-row edit contention instead.
* A future writer that attaches immutable history to an existing saved draft must use the same workspace-before-placement lock protocol. This design does not claim safe direct out-of-protocol administrative writes; eligibility in the final UPDATE reduces risk but is not predicate-lock magic under READ COMMITTED.

## Alternatives considered and synthesis decision

**Chosen: repository-contained transition with composition audit.** One internal method hides relation topology, mutable/pristine discrimination, digest/replay/CAS and exact result. Caller only needs its existing workspace-mutation convention, plus replay flag for audit. Reuses two established draft files, with no service factory or additional application layer. We accept that the repository contains a bounded domain transition in exchange for preventing an unsafe generic persistence API and minimizing this checkpoint's new interfaces. `bindRemoteOperation` already owns immutable binding/replay semantics in this repository (`repository.ts:189–224`).

**Structurally distinct viable alternative: application-owned `editSavedDraft(tx,context,command)` service.** Put digest, receipt, locks, eligibility, update and audit together in `application/drafts.ts`, following `application/scheduling.ts`; composition then makes one call and repository remains unchanged. This has slightly greater interface depth because replay/audit is fully hidden, and it is the preferred shape if saved drafts immediately gain several cross-owner behaviors. For this caption-only slice it introduces another command owner alongside existing `composition.createDraft`/`repository.createDraft` without a corresponding dependency boundary. Reject an application service built from exposed repository `loadDraft/checkHistory/update/remember` methods: it creates temporal decomposition and makes callers coordinate the invariant. If synthesis chooses application ownership, keep the complete atomic command there and do not split it across a shallow repository API.

**Rejected: generic PATCH placement or reuse review/reschedule.** Exposes execution fields, immutable snapshot representation or Creative dependencies; would make a saved-only operation contingent on provider configuration and invite edits of pending reschedule reviews. A state-only predicate is unsafe by actual current source, not merely hypothetical future scope.

Red-flag screen: one public edit path; no mirrored editable-field list; no direct HTTP/Drizzle types exposed; one owner for eligibility and digest; private helpers; no new storage of derived state; no caller-driven temporal stages. Existing POST ownership is preserved. The internal replay bit is an intentional adaptation point for the existing audit owner, not a new user-visible protocol flag.

## Verification specification and first implementation step

Start with behavior tests against a temporary baseline worktree: a valid saved-draft PATCH must fail there because the route/entry point is missing; introduce tests and a scaffold together only after recording that baseline failure. Also prove mutation strength by temporarily replacing the eligibility predicate with state-only and requiring the reviewed/reschedule tests to fail, and by bypassing CAS/replay in an isolated patch to ensure the stale/retry assertions fail. Restore the production candidate before final runs. Missing-import failure establishes new capability absence; unsafe-variant failures establish the guard tests are sensitive.

Use the real bound route and Identity helpers, PGlite/Drizzle migrations0007+0015+0016 (extend the bound-route fixture, which currently loads only0007):

* Create via actual POST with providers absent, edit via actual PATCH as a current member, check exact response/read-back payload and revision, creator/creation key/digest/time unchanged, and one additional audit/receipt. Member other than creator may edit because permission is workspace member, not author-only.
* Strict validation: invalid path UUID, missing caption, oversized caption, invalid/boundary/overflow expected revision, non-null media, unknown fields including state/reason/approvedDigest/scheduling fields, JSON/body/content/origin guards. Reject before composition where applicable.
* Cross-workspace target and current nonmember404; authenticated member replay after removal404; different member same-key409. Exact same-key retry returns identical full stored result after an intervening valid edit and adds no audit. Changed target, kind (existing scheduling receipt), expectedRevision, caption or actor conflicts. Different key stale revision conflicts.
* Parameterized state/flag/history guard cases and malformed saved payload; include review-created draft1 and real PR67 reschedule-created draft>1 using real scheduling service with supplied fake owner ports. Assert snapshots/reviews/jobs/retentions/operational evidence are byte-equivalent before/after rejected PATCH, not only that status is409. Released/expired records remain disqualifying.
* Inject a real transaction failure after placement UPDATE through audit insert failure (e.g. isolated fixture trigger rejecting only this action) and verify caption/revision/timestamps/receipt/audit all remain unchanged. Drop failure, retry same key and expected revision, assert one successful transition. A receipt-table failure should similarly roll back the update.

Native PostgreSQL proof is required, not supplied by PGlite or Promise.all alone. Reuse the guarded local harness pattern from `application/scheduling.postgres.integration.test.ts:14–31,204–247`: both explicit test URL and attested data directory, realpath server-data-directory check, independent pooled connections/backend PIDs, no `.env.local` or production URL. Prefer new `infrastructure/draft-edit.postgres.integration.test.ts` focused on the actual repository command plus real `withWorkspaceMutationInDb`; do not manufacture a WorkspaceContext for the authorization race.

Run deterministic barriers: A holds workspace transaction; B records its backend PID before entering actual Identity helper; observer confirms `pg_stat_activity.wait_event_type='Lock'`; release A; assert expected outcomes and persisted rows. Cover (1) competing distinct keys/stale expected revision, (2) identical key replay, (3) A rollback after command work then B success at original revision. Add a membership-removal-commits-first variation if within checkpoint: B waits, then actual helper rechecks and rejects before receipt replay. Do not accept skipped/unconfigured native tests as a pass. Use timeout/finally gates and drain transactions before cleanup. Inspect readback through a third connection after commits.

Expected execution order: read local Next guide; write focused failing boundary/persistence tests; implement these bounded interfaces; run focused tests and native contention; run targeted lint/typecheck plus the existing Publishing/scheduling suite and route inventory. Existing native suite remains a regression check. Record exact tree/hash, commands, pass/fail/skip counts and limitations in the checkpoint artifact. No live-provider or browser proof is necessary for a new API with no UI change, and no provider acceptance is claimed.

## Open questions and risks

No human decision is needed to implement this conservative slice. The narrower null-only media contract deliberately rejects non-null references with400 rather than POST's existing503; document this as strict PATCH validation. Later media attachment requires a separate reviewed owner contract, not relaxing this command's persisted-history guard. Later UI work will need a richer draft read contract (current `listPlacements` lacks caption/revision); that read expansion is outside this backend PATCH checkpoint and must not be silently implied as complete.
