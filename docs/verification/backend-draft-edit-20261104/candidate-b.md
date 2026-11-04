# Candidate B: application-owned unscheduled-draft command

Design only; grounded in `/Users/mf/dev/fastlane-reschedule-20261104` at `edfd3fec`. No implementation or repository writes. Own only this artifact.

## Problem

Add the planned PATCH drafts/:id slice without turning the word `draft` into permission to modify immutable reviews. The actual create path persists an unlinked JSON draft at revision 1; the reschedule path also writes state `draft`, but carries snapshots, retention and delivery history. Generic edits must accept only the first shape. Existing workspace locking, member authorization, command receipts and audit provide all necessary persistence; no migration, Creative integration, dispatch or UI is needed.

## Usage (caller first)

A same-origin authenticated workspace member replaces the caption of a plain unlinked draft. PATCH is deliberately a bounded caption-edit command, not JSON Merge Patch. Its full intent is explicit; omitted caption is invalid, empty caption is valid, media references may be omitted or null.

```ts
// Browser/API consumer, illustrative only; no UI in this slice.
await api.patch(`/publishing/workspaces/${workspaceId}/drafts/${draftId}`, {
  requestKey: crypto.randomUUID(), expectedRevision: 1,
  caption: 'Revised caption', creativeVersionId: null, mediaId: null,
});
// HTTP 200: {data: {id: draftId, state: 'draft', revision: 2}}

// A retry must reuse the same key AND every normalized intent field.
await api.patch(path, sameBody); // same result revision 2; no second audit/write

// A different member may edit the current draft, with their own key.
await api.patch(path, {...body, requestKey: anotherKey,
  expectedRevision: 2, caption: ''}); // revision 3, creator preserved
```

A stale new command returns 409. A prior successful command can replay revision 2 after another command reaches revision 3; it is a receipt, not a fresh read. The caller refreshes separately if it needs current state. A removed member cannot retrieve that receipt. Wrong tenant or absent target returns 404; recognized reviewed/executable/ambiguous target returns 409. Unknown body fields and malformed UUIDs/revisions return 400. Valid non-null media references return the current create-draft unavailable error (503), with no write; malformed references return 400.

## Shape

### DTO and result

Add the exported external request/result contracts to `modules/publishing/contracts.ts` (all paths below are relative to `/Users/mf/dev/fastlane-reschedule-20261104/apps/web/src`). No new barrel, public SQL types, factory/dependency abstraction or command framework.

```ts
export type DraftEditRequest = Readonly<{
  requestKey: string;            // UUID
  expectedRevision: number;      // integer 1..2147483646
  caption: string;               // required, <=5000 UTF-16 units; preserve whitespace
  creativeVersionId: string | null; // normalized omitted -> null
  mediaId: string | null;           // normalized omitted -> null
}>;
export type DraftEditResult = Readonly<{
  id: string; state: 'draft'; revision: number;
}>;
```

Maximum expectedRevision leaves room for the next PostgreSQL integer revision. The route validates `.strict()` JSON and both UUID path segments. No scheduled date/account/mode/status/provider options can be supplied. Do not default missing caption to empty and accidentally erase text. Match existing caption length semantics. Parse once at the HTTP boundary; inside the command use a private normalized domain intent `{requestKey, draftId, expectedRevision, caption}` only after the null-media check. Do not re-export the wire schema into business logic.

### Module map and signatures

* New `app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route.ts`: PATCH only, `identityRoute(withPublishingErrors(...))`, `guardMutation(request)` before handling, matching the existing draft POST wrapper. No dynamic sibling parameter collision.
* `modules/publishing/presentation/handlers.ts`: add `draftEditHandler(request): Promise<DraftEditResult>`, strict path/body parse then one composition call. Existing collection GET/POST stay intact.
* `modules/publishing/composition.ts`: add `editDraft(workspaceId: string, draftId: string, input: DraftEditRequest): Promise<DraftEditResult>`. Reject unsupported media, `requireActor()`, then `withWorkspaceMutation(actor, workspaceId, 'member', (tx, context) => editUnscheduledDraft(tx, context, normalizedIntent))`. This boundary owns current authorization and the transaction.
* New `modules/publishing/application/draft-edit.ts`: one exported application command `editUnscheduledDraft(tx: AppTx, context: WorkspaceContext, intent: DraftEditIntent): Promise<DraftEditResult>`. It owns classification, receipt binding/replay, revision CAS and transactional audit. No external callers besides composition/tests. Private intent type is imported by composition only if inference cannot keep it private; it is never an API re-export. This follows current `application/scheduling.ts` supplied-AppTx shape rather than pretending the repository already owns scheduling policy.
* `PublishingRepository.createDraft` remains the sole create operation. No new repository CRUD primitives and no extract/load/save chain.

```ts
// Sketch only, not implementation.
export async function editUnscheduledDraft(
  tx: AppTx, context: WorkspaceContext, intent: DraftEditIntent,
): Promise<DraftEditResult> {
  // TODO supplied transaction already holds workspace row FOR UPDATE.
  // TODO bind receipt digest to versioned command kind, actor, target and intent.
  // TODO replay exact prior result before inspecting mutable target revision/state.
  // TODO lock target, classify all history, compare expectedRevision.
  // TODO update allowed fields under CAS, audit once, save exact receipt.
  throw new Error('not implemented');
}
```

The application command is deep: callers supply one intention and receive one result, without coordinating receipt reads, history checks, update, audit or remember stages. State ownership remains Publishing; Identity owns authorization/serialization. Private SQL helpers in this same file may simplify a query but must not form a second public update path. This is a bounded extension of current scheduling architecture, not an architecture migration.

### Precise invariants and execution order

1. Composition enters the real `withWorkspaceMutation` before any receipt lookup. Identity locks `identity_workspaces` and checks present membership, using the same supplied AppTx. A live member may edit another member's plain draft; `createdBy` is authorship, not access control. No stored original-author membership substitutes for today's caller membership.
2. Construct SHA-256 over an explicit ordered tuple, e.g. `['publishing.draft-edit.v1', context.actor.userId, context.workspaceId, draftId, expectedRevision, {caption, creativeVersionId:null, mediaId:null}]`. Use one private digest function, no ambiguous raw JSON/property ordering. The receipt primary key is existing `(workspaceId, commandKey)`; kind and actor are digest-bound because no columns exist for them. A collision with another actor, draft, revision, caption or scheduling command is 409. Do not scope the key to actor or add another receipt table.
3. Read existing receipt. Matching digest returns the exact durable `{id,state,revision}` immediately, after current authorization and before stale-revision checks. Wrong digest returns 409. Do not execute audit, history cleanup or mutation on replay. Validate remembered result shape (state draft, matching id, positive integer revision) rather than unsafe generic JSON casts; malformed legacy/corrupt receipt fails closed with conflict.
4. Select target with `(workspaceId,id)` and lock it after workspace lock. Absent/foreign is 404. A fresh command is editable only when `state='draft'`, `approvedDigest IS NULL`, `automationRequested=false`, `reason IS NULL`, valid positive incrementable revision, and draftPayload is exactly a supported saved-only object: string caption <=5000 and both media IDs null. Reject missing keys, unknown keys, linked media, arrays and legacy ambiguous payloads rather than overwrite data silently.
5. Require **no rows at any revision** for this workspace/placement in `publishing_placement_snapshots`, `publishing_reviews`, `publishing_jobs`, or `publishing_review_retentions`. Include released retention, cancelled/completed/obsolete jobs and expired/superseded reviews. Checking only current revision, live holds, scheduled state or approvedDigest is unsafe. Snapshot fields include executionApprovalId and provenanceApprovalDigest, so no snapshot is the local immutable-approval exclusion. There is no independent publishing execution-approval table to fabricate checks against. Any matching row or non-null reason rejects with 409. Do not release media, expire reviews, modify snapshots or clean history as part of edit.
6. Require stored revision equals expectedRevision. UPDATE only draftPayload `{caption,new; creativeVersionId:null;mediaId:null}`, currentRevision+1 and database updatedAt. Its WHERE repeats workspace/id/expectedRevision/state/approval/automation/reason conditions; predicate history can be repeated as NOT EXISTS if convenient, but the authoritative policy remains one private function/query in this file. Zero rows is conflict. Do not update placement requestKey/requestDigest/createdBy/createdAt or approved state. Even an identical caption under a new key is a new revision; retry identity is defined by key.
7. Append existing `publishing.placement.changed` audit, metadata `{state:'draft'}` only, and insert receipt with exact result, all within that AppTx. No caption, media, digest or caller request body in audit. `ensurePublishingAuditActionsRegistered` follows existing command usage. No feed event: existing createDraft only audits; this slice does not invent publication evidence for a caption change.
8. Any validation/CAS/audit/receipt error rolls back update and all local effects. Failed commands leave no receipt; retry after correction is possible. Receipt insertion does not use an upsert that overwrites an existing command.

## Alternatives considered and synthesis decision

**Chosen: application-owned atomic command.** This is structurally distinct from expanding the repository: one supplied-AppTx function owns edit classification, receipts and audit, just as the existing scheduling application service directly owns those domain transitions. It hides the operation behind a single signature while composition owns actor/workspace admission. It avoids teaching composition the ordering of four history checks and three writes.

**Repository-contained `editDraft` with audit inside repository.** Equally short surface but changes repository's current persistence role into an authorization-aware audited-command owner; its createDraft does not audit and scheduling bypasses it for domain transitions. If audit stays in composition, the repository must return a replay flag to prevent duplicate audit, leaking receipt internals. This is plausible for a later deliberate consolidation but loses here on ownership consistency and scope.

**Generic `loadDraft`/`saveDraft` repository plus composition command orchestration.** Reject: caller must order receipt, history, state, revision, save, audit and remember. It exposes rather than hides the hard invariant and creates reusable unsafe mutation primitives.

No shared scheduling-receipt refactor in this slice: its private helpers support existing contracts, and extracting a generic command runner would expand the review surface. A tiny fixed digest implementation specific to edit is preferable to a generalized framework. Do not move createDraft into the new command as incidental cleanup.

## Tradeoffs accepted

* Accept workspace-wide serialization already required by Identity in exchange for safe atomic history classification and compatibility with scheduling lock order.
* Accept rejecting ambiguous and historically reviewed drafts in exchange for proving no approval/retention/execution mutation. Future reviewed editing needs its own command and cleanup contract.
* Accept strict null-only stored payload classification in exchange for preserving legacy/unknown metadata; do not silently backfill.
* Accept receipt responses containing historical revision in exchange for durable idempotency; current state remains a read responsibility.
* Accept two narrow command implementations alongside the existing create persistence path in exchange for a bounded change. No second edit path is introduced.

## Race and rollback proof required

All normal scheduling mutations acquire the same workspace lock through scheduling-composition. Review/reschedule/cancel and the proposed edit cannot interleave their history-classification writes under that lock. Target lock follows it; CAS protects against stale callers and detects unexpected changes. Worker changes to executable placements do not make them editable because any snapshot/job history excludes them. Do not claim row locks protect against arbitrary direct SQL writers that ignore the workspace protocol; tests must use real service admission where available.

Native PostgreSQL proof uses two actual connections and explicit barriers, no sleep-only assertion:

1. A acquires workspace lock; B starts an authenticated edit via `withWorkspaceMutationInDb`. Verify B is waiting on A with database lock/wait evidence or a bounded acquisition barrier. Commit A's edit at revision 1; B with a different key and expectedRevision 1 then receives 409. Final payload/revision/audit/receipt counts prove exactly one transition.
2. Same intent/key race: second connection waits, then replays exactly revision 2; one audit and one receipt. Same key/different actor or caption yields conflict, not another edit.
3. Hold workspace lock while deleting membership in the first transaction, commit, and let queued edit replay attempt acquire it: current membership check yields 404, no receipt response. Use the same Identity lock discipline for revocation setup.
4. Begin an edit transaction, inject failure after the placement UPDATE but before receipt commit (an audit throwing trigger or narrow transaction test wrapper), assert original payload/revision, no audit and no receipt from a fresh connection, then retry succeeds. A deliberately pre-existing colliding receipt covers conflict-before-write separately.
5. Prove an actual PR67 reschedule-created draft is rejected and its snapshot/job/review/retention rows remain byte-for-byte unchanged. Repeat after reload/new command instance. In a controlled competing-history fixture, A adds immutable history while holding workspace lock, B edit waits, then rejects after A commits; this tests lock order without claiming an unsupported plain-draft scheduling endpoint exists.

Use the repository's attested local native Postgres convention (`SLOWLANE_SCHEDULING_TEST_DATABASE_URL` plus `SLOWLANE_SCHEDULING_TEST_DATA_DIR`, realpath/data_directory checks) rather than external DB or invented credentials. Run native test explicitly and report its executed count; a skipped suite is a verification gap, never proof. PGlite validates SQL and rollback, not two-connection contention.

## Regression strategy and bounded checkpoint

Start with the route regression and demonstrate baseline red: PATCH route absent; after minimal route binding, success still fails until command exists. Use no mocks for Identity/workspace transaction/persistence/audit. Existing bound-route test infrastructure uses real PGlite/Drizzle with Clerk identity stub and database migrations; add a new fixture that loads all migrations needed for command and retention tables, rather than copying its 0007-only setup blindly.

Required cases: member edits owner-created plain draft; exact result and revision; persisted caption; empty caption; omitted caption invalid; unknown field/non-null media/no-write; other tenant/missing target; invalid UUID/revision/bounds; removed member retry; same-key replay after later edit/restart; actor/kind/target/expectedRevision/caption digest mismatches; stale key; creator and create-request identity unchanged; repeat POST create with original requestKey preserves original creation digest and causes no duplicate placement; every protected history category independently rejects, including released/expired/completed history and reschedule draft reason; malformed/linked stored JSON rejects. Assert no snapshots, reviews, holds, jobs, dispatch, Creative calls or publication feed evidence created by success. Do not alter original create replay semantics in passing: it may return the placement's current revision because repository.createDraft returns the row.

At the 45–75 minute implementation checkpoint: concrete strict route/command/tests, relevant lint/typecheck and focused Publishing tests, plus native two-connection proof or an explicit blocker. Existing scheduling/reschedule tests must remain green. No schema, UI, provider, production or unrelated cleanup. If ambiguity requires widening contracts or migrations, stop the slice and report the evidence rather than invent compatibility.

## Source evidence

* `modules/publishing/presentation/handlers.ts:118–141`: current strict create input and collection dispatch; no edit.
* `app/api/publishing/workspaces/[workspaceId]/drafts/route.ts:1–12`: mutation guard and Identity/Publishing error wrapper pattern.
* `modules/publishing/composition.ts:515–574`: current saved-only create policy, actor/member mutation, hash, audit and `{id,state,revision}` result (line numbers may shift; symbol `createDraft` authoritative).
* `modules/publishing/infrastructure/repository.ts:396–435`: create key/digest immutable identity and persisted creator; existing creation replay returns current row.
* `modules/publishing/infrastructure/schema.ts:133–252,275–329,588–630`: placements, immutable snapshots/reviews/jobs, workspace command receipt, retentions.
* `lib/auth/workspace.ts:18–83`: workspace row lock before membership lookup and supplied transaction mutation.
* `modules/publishing/application/scheduling.ts:70–120,448–465`: actor/kind-bound digest and durable replay pattern; `:812–850`: reschedule writes draft state, non-null reason, next snapshot and retention.
* `modules/publishing/scheduling-composition.ts:230–263`: member scheduling commands enter workspace mutation.
* `modules/publishing/infrastructure/bound-routes.integration.test.ts:1–121`: real route/Identity/PGlite fixture with creation audit assertion.
* `modules/publishing/application/scheduling.postgres.integration.test.ts:1–40,110–130`: explicit native database/data-directory configuration and workspace-lock fixture convention.
* `docs/slowlane/feature-planning/publishing/technical-spec.md:9,45–54`: shared owner boundary and planned draft PATCH. Plan uses conceptual commandKey/expectedVersion; this slice deliberately follows implemented requestKey/expectedRevision naming.

## Open risks and next step

No user decision is needed for the bounded proposal. Verify exact migration setup and native local database availability before promising proof; failing those is an implementation evidence gap. The first implementation step is a baseline-red authenticated PATCH success/replay regression using the existing bound-route pattern, followed by the single application command above.
