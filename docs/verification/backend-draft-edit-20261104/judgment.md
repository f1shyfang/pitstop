# Independent saved-draft edit judgment

Verdict: bounded implementation GO using B's application-owned atomic command, after the mandatory grafts below. No repository source edits or DB operations performed. This is independent same-model-family design judgment, not provider diversity or implemented-behavior acceptance.

## Scores and selection

0 missing, 1 partial, 2 explicit and viable.

| Criterion | A | B |
|---|---:|---:|
| Exact unreviewed-only domain boundary | 2 | 1 |
| Fresh auth, bound replay, tenant isolation | 2 | 2 |
| Transactional CAS/history/rollback concurrency | 2 | 1 |
| Minimal deep interface/current conventions | 1 | 2 |
| Meaningful bounded portable/native proof | 2 | 2 |
| Total | 9/10 | 8/10 |

A has the stronger complete safety predicate. B's four-table predicate misses independent execution history, so it is not acceptable unchanged. Choose B as the maintainable implementation base after grafting that predicate: replay, policy, CAS, receipt and audit all stay inside one supplied-AppTx application command. A's replay flag leaks audit-order coordination into composition and is unnecessary. Both candidates agree that generic repository load/check/save primitives and scheduling-command reuse would make the boundary shallower and less safe.

## Consolidated implementation contract

Use these names and shapes consistently in `modules/publishing/contracts.ts`:

```ts
type DraftEditRequest = Readonly<{
  requestKey: string;
  expectedRevision: number;
  caption: string;
  creativeVersionId: null;
  mediaId: null;
}>;
type DraftEditResult = Readonly<{
  id: string;
  state: "draft";
  revision: number;
}>;
```

Caption is required, 0..5000 UTF-16 units, preserving whitespace; empty clears it. Expected revision is an integer 1..2147483646. Omitted media keys normalize to null; any non-null media value is **400**, not 503. This endpoint deliberately accepts only unlinked drafts, and no provider/Creative configuration or unavailable-capability branch belongs in its behavior. Existing POST's 503 contract remains unchanged. The minimal result matches current creation convention; persisted caption is verified through storage in tests, while subsequent draft-read/UI expansion stays separate. A successful old receipt returns its historical result, not current state.

- HTTP: PATCH `/api/publishing/workspaces/[workspaceId]/drafts/[draftId]`, existing identity/error/mutation-guard envelope, strict body, validate both UUID path segments. Reject author/state/execution/content-reference injection. Normalize UUID representation consistently before binding intent.
- Composition: `editDraft(workspaceId, draftId, input): Promise<DraftEditResult>` obtains actor, then one member `withWorkspaceMutation`; invoke the application command inside it. Defensively enforce the null-only contract for trusted callers as well, without a second generic wire parser. Do not consult receipts before current membership authorization.
- Application: new `application/draft-edit.ts`, one `editUnscheduledDraft(tx, context, intent): Promise<DraftEditResult>`. It owns receipt binding/replay, scoped lock and eligibility, CAS, one audit and receipt persistence. Small private helpers are fine. No factory, new port, exported CRUD stages, generic command runner, repository edit primitive or schema migration.

## Atomic state and history policy

Within the already authorized workspace transaction:

1. Hash one fixed, versioned normalized intent binding kind `publishing.draft-edit.v1`, workspace, actor, target draft ID, expected revision, caption and null media semantics. Existing workspace/commandKey table supplies key identity; its namespace remains shared with scheduling. Reused key with changed actor/kind/target/revision/caption conflicts. Never overwrite another receipt.
2. Replay a matching stored result before reading current mutable placement state. Validate the small result shape, target ID, state draft and revision exactly expectedRevision+1; malformed matching receipts fail closed. Replay performs no state cleanup, mutation, audit or new receipt. Transport request IDs remain fresh outside the stored data result.
3. Lock placement by workspace AND ID after workspace lock. Missing/foreign is 404. Require state draft, approvedDigest null, automationRequested false, reason null, incrementable positive current revision equal expectedRevision. Existing draftPayload must be exactly the three supported fields: bounded string caption and both references null. Reject unknown/missing keys, arrays, linked data and ambiguous legacy JSON with 409 rather than erase it.
4. Graft A's **complete independent exclusion list**, each scoped by workspace AND placement and with no status/revision/expiry filters: snapshots, reviews, jobs, review retentions, attempts, operation headers, allowance reservations, settlements and feed events. All nine categories disqualify the edit, including released/expired/completed rows. Source confirms attempts, headers, allowances, settlements and feed rows can bind placement independently of jobs; joining only through jobs would hide them. Observations/current are covered by their operation-header relation. Any existing job already rejects, so its evidence inbox cannot rescue eligibility; unassignable orphan inbox rows have no placement binding and must not be guessed or globally block the workspace. Audit rows, old edit receipts, account rows and global allowance days do not disqualify a plain draft.
5. UPDATE only exact normalized draftPayload, incremented currentRevision and DB-clock updatedAt. CAS repeats workspace/id/expectedRevision/state/null approval/manual/null reason and must return one row. Preserve createdBy, createdAt, original placement requestKey and requestDigest, all immutable/history tables, and state. Same caption plus a new key is a new accepted revision. A private SQL eligibility expression may be reused in SELECT/UPDATE; do not duplicate hand-maintained history lists. Under the existing workspace-lock protocol a separate history check plus CAS is sufficient; repeating NOT EXISTS is optional hardening and does not prove safety against arbitrary writers ignoring that protocol.
6. Append existing state-only draft audit and insert exact result receipt inside the same AppTx. Any failure rolls all writes back; no failed-command receipt. No provider, Creative, feed event, snapshot, review, job or retention mutation. Original POST retry semantics stay unchanged: it may return the original placement's current row; do not rewrite creation idempotency or its existing audit behavior in this slice.

## Bounded verification contract

Baseline-red: add one real authenticated bound-PATCH success/replay test against the prior tree and preserve the actual failure. A missing route proves missing capability only. The positive and rejection assertions below provide behavioral strength; a full mutation-testing framework or repeated temporary implementation variants is not required for this checkpoint.

Portable tests use real Drizzle/PGlite persistence, current Identity workspace admission and audit through the bound route where feasible, with only external identity/provider owners stubbed. Extend the current 0007-only fixture to the exact required canonical tables/migrations; do not assume missing tables count as empty history.

Required cases:

- Edit owner-created draft as another current member; persisted caption, empty caption, revision/result, exactly one receipt/audit, unchanged creator/create key/digest/time and no new immutable/execution records.
- Strict null-only/body/path/bounds validation, foreign/missing target, nonmember denial. Exact replay after a later edit/new command instance, changed actor/target/kind/revision/caption conflict, stale fresh key, and repeated original POST creation identity unchanged.
- Every one of the nine history categories independently rejects with no writes, including actual reviewed revision-1 and real PR67 pending reschedule drafts; expired/released/terminal records remain protected. Reject malformed/linked stored payload and placement state/approval/automation/reason flags. Retain byte-equivalent history on rejection.
- A real post-UPDATE transaction failure (e.g. audit trigger failure) proves original payload/revision/time, no receipt/audit from a fresh read; remove the fault and retry same key successfully. Test command collision separately before writes. No need for native fault injection if portable SQL rollback already proves it.

Use **three focused native tests**, with the existing explicit attested local DB convention and independent actual connections, not a new harness framework:

1. Different keys/same expected revision: observe second backend waiting on workspace lock, release first successful edit, assert one success/one409 and one state/receipt/audit transition.
2. Same key/actor/intent: same observed wait, both return the exact same receipt, one increment/receipt/audit. Changed-intent/actor collisions can remain portable.
3. Queue a previously successful key behind membership revocation under the workspace lock; after revocation commits, actual Identity transaction admission denies replay and no response/state change is accepted. Use real `withWorkspaceMutationInDb` or equivalent actual `requireWorkspaceInTransaction` inside the test's supplied transaction; do not manufacture a WorkspaceContext for this claim. These tests prove DB-backed Identity membership semantics, not live Clerk/browser authentication.

No invented edit-versus-review-on-the-same-saved-row race: current review creates a different placement. No required fourth native rollback or provider test. Run relevant Publishing regressions, typegen/tsc and lint over every changed artifact, plus exact-head CI before merge. Report unavailable native/build checks as gaps, never skipped passes.

Ownership is the narrow route/contracts/handler/composition/application command and focused tests/verification artifacts. Leave repository creation, reschedule semantics, media attachments, read DTO expansion, UI, migrations, dispatch and production operations untouched. Reassess at 45–75 minutes if these concrete obligations require scope expansion. Proceed only with this null-only, unreviewed-history-free command; B's original partial history guard and 503/string-reference DTO are superseded by this judgment.
