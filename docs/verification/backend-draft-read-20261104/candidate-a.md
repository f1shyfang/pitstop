# Candidate A: one current-caption detail projection

## Problem and grounding

The saved-draft POST/PATCH result has a revision but the list omits caption and revision. The same placement table also owns reviewed placements and reschedule reviews, so reading `draft_payload.caption` indiscriminately invents current authority. At source `9e549f03`, `scheduling.ts` creates a snapshot alongside its review-created draft; reschedule increments `current_revision` and inserts another snapshot without rewriting `draft_payload`. Calendar already joins snapshot on workspace, placement and current revision. `draft-edit.ts` permits only strict unlinked payloads, default draft flags, and absence of nine histories. Reading is broader than permission to edit.

Source inspected: `application/{draft-edit,scheduling,calendar}.ts`, `contracts.ts`, `composition.ts`, `infrastructure/{repository,schema}.ts`, `presentation/{handlers,errors}.ts`, bound draft-edit and calendar tests, Identity actor/workspace/route helpers, and reviewed Publishing implementation plan. The plan expressly accepts the existing workspace-lock transaction helper for atomic member reads. `requireActor` only reads; it does not provision users.

## Usage first

```ts
// Ordinary reload after saving, without provider configuration.
const detail = await getDraftDetail(workspaceId, draftId);
// { id, state: "draft", revision: 3, caption: "Saved caption", updatedAt: "...Z" }

// Reviewed or pending-reschedule placement uses its CURRENT snapshot caption.
const reviewed = await getDraftDetail(workspaceId, reviewedPlacementId);
// Same small DTO; state can be "draft" and still does not grant PATCH eligibility.

// HTTP: authenticated GET /api/publishing/workspaces/:workspaceId/drafts/:draftId
// Existing identityRoute envelope: { data: detail, meta: { requestId } }.
```

This operation reads a placement reached through the existing drafts namespace. It does not promise that every returned item is an editable saved draft. No `editable`, `allowedActions`, media IDs, source discriminant or new version envelope is added. PATCH remains the sole authority for whether the member can edit at the expected revision.

## Two structurally distinct shapes

1. **Saved-only resource.** GET resolves strict unlinked saved drafts only; reviewed/scheduled/rescheduled items receive a generic 409. This is the shortest implementation, but callers of the existing list must learn which listed IDs detail can open. If it advertises editability, it must share the complete nine-history policy rather than infer it from state. A public detail API would be shallow because the caller still needs another placement-detail operation for current immutable intent.
2. **Current-caption projection (chosen).** One tenant-scoped query obtains placement plus optional current snapshot and a historical-snapshot-exists bit. One private projector chooses the authoritative caption or fails closed. The five-field DTO hides storage authority selection from callers and supports current immutable intent without exposing its representation. It needs no new write policy or producer integration.

These are different resource boundaries, not two query styles. Choose 2 because the existing list already returns all placement states and the current-snapshot join is established in calendar. Keep the interface smaller than a discriminated full saved/scheduled document: callers currently need caption/revision, not schedule/media/account/provenance detail.

## Contract and signatures

```ts
// contracts.ts: public wire-safe output; no persistence types.
export type DraftDetail = Readonly<{
  id: string;
  state: PublicationState;
  revision: number;
  caption: string;
  updatedAt: string; // finite ISO UTC; milliseconds are sufficient for display
}>;

// composition.ts: authenticates and admits current membership atomically.
export async function getDraftDetail(
  workspaceId: string, draftId: string,
): Promise<DraftDetail> { throw new Error("not implemented"); }

// PublishingRepository: private module read, scoped by constructor workspace.
async getDraftDetail(draftId: string): Promise<DraftDetail> {
  // TODO one SELECT and private boundary projection described below
  throw new Error("not implemented");
}

// presentation/handlers.ts: canonical UUID path validation, no body/query options.
export async function draftDetailHandler(request: Request): Promise<DraftDetail> {
  throw new Error("not implemented");
}
```

Do not add an application query layer merely to forward repository arguments. Repository already owns scoped read SQL and calendar projection precedents. Keep the detail row/projector unexported in `repository.ts`; the public surface returns only the DTO.

Boundary projection rules, in order:

1. No tenant-scoped placement: NOT_FOUND/404. Validate known `PublicationState`, positive integer revision up to PostgreSQL int max (2147483647 is readable even though another PATCH is impossible), finite supported updatedAt, and caption string length <=5000.
2. Matching snapshot at `(workspace_id, placement_id, current_revision)`: use **only that snapshot caption**. Malformed draft payload is irrelevant and is never serialized. Do not load/check provider, media, review expiration or readiness to read persisted text. State `draft` with a snapshot is legitimate.
3. No current snapshot but ANY snapshot for this workspace/placement: CONFLICT/409; do not use historical snapshot or stale payload. A missing current immutable authority must not silently become a saved draft.
4. No snapshots: allow only state `draft`, approvedDigest null, automationRequested false, reason null, and exact payload keys `caption,creativeVersionId,mediaId`, caption <=5000, both IDs null. Otherwise generic CONFLICT/409. Extra payload keys or linked references do not leak. Do not use SQL `->>` coercion to turn a non-string caption into a string.

Importantly, rule 4 is a **read source classification**, not an editability predicate. A strict saved draft with a completed job/attempt/reservation/feed event but no snapshots may be read; PATCH still rejects it under the nine-history policy. GET has no `editable` claim, so duplicating that policy would unnecessarily bind this read to all write exclusions. Explicitly test this distinction. If synthesis instead demands that such rows be unreadable, stop and make that a deliberate contract choice; do not quietly advertise editability or copy all write conditions into this read.

## Query, authorization and side effects

Use `requireActor()` then existing `repositoryInWorkspace`/`withWorkspaceMutation(actor,workspaceId,"member",...)`. It locks the workspace, checks current membership, supplies the transaction and canonical workspace ID. Member and owner can read; creator identity is not an access restriction. Revocation before admission yields 404. Foreign workspace targets and missing IDs yield the same generic 404. Validate and lowercase both route UUIDs with the PATCH pattern; malformed paths return 400. No mutation guard is applied to GET.

Execute **one SELECT**: placements LEFT JOIN snapshots on workspace, placement id AND current revision, filtered by tenant + draft ID; add correlated `EXISTS` over snapshots for the same tenant/id. Select only placement id/state/currentRevision/updatedAt, internal classification flags and payload, current snapshot revision/caption and exists bit. Both current caption and revision come from one PostgreSQL statement snapshot; do not separately load placement then current snapshot. Primary key guarantees at most one current match. This avoids a native read-race project; add one only if implementation abandons the single statement or reveals uncertain semantics.

Use `identityRoute(withPublishingErrors(draftDetailHandler))`, preserving private,no-store and Vary:Cookie for every success/error. The read acquires the existing workspace row lock but performs **no durable changes**: no audit registration/call, no command receipt, no retention cleanup, no feed allocation, no snapshots, no placement timestamp/revision update, no provisioning, no provider calls. Avoid copying `ensurePublishingAuditActionsRegistered()` from list composition: that is unnecessary global setup for this new read.

Public JSON is constructed from five allowlisted keys. Never spread placement/payload/snapshot/receipt objects. No caption/payload in errors or logging. Snapshot digest/provenance/media/account/provider options/credentials/request identity/author are never returned. Timestamp formatting must fail closed for infinity or unsupported years rather than throw during response serialization or emit null.

## File ownership and bounded implementation

Implementation owner: `contracts.ts`, `composition.ts`, `infrastructure/repository.ts`, `presentation/handlers.ts`, existing `app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route.ts` (add GET, preserve PATCH), plus one `infrastructure/draft-detail-routes.integration.test.ts`. Keep all types/projector helpers local except DTO and getDraftDetail composition entry point. No edits to draft-edit write policy, schema/migrations, UI, provider/runner, shared auth runtime or existing list behavior.

Independent proof owner: only a separate `infrastructure/draft-detail-contract.integration.test.ts` if delegation is used, exercising the real route against independent database fixtures. Do not have two agents edit repository.ts or the same test file. Reuse the real Clerk boundary mock + real Identity DB helpers with PGlite, and load current Identity/Publishing migrations (0000/0001/0002/0007/0015/0016 as required), not a hand-copied subset of table definitions. No live account/provider/database.

## Test partition and acceptance

- Main bound suite: POST -> GET -> PATCH -> GET returns exact current caption/revision; owner and another current member read; unsigned401; missing/foreign/revoked404; malformed UUID400; uppercase IDs canonical; all success/error responses private,no-store/Vary Cookie. GET succeeds with provider configuration absent.
- Source authority/privacy suite: current snapshot beats stale/secret-bearing payload; actual scheduling review -> confirm -> reviewReschedule loads revision2 current snapshot, never payload/revision1; missing-current-with-history409; malformed plain payload and unknown state/revision/timestamp409; valid empty/max caption; max readable revision. Exact five-key DTO assertion prevents private fields and accidental editability additions.
- Semantics: snapshot-backed state draft reads successfully while PATCH rejects; strict saved draft with non-snapshot immutable history reads successfully while PATCH rejects. Do not pretend a state-only `editable` predicate is established.
- Read-only proof: snapshot relevant DB tables/counts/placement values before and after repeated GET and rejected GET; unchanged audits/receipts/jobs/retentions/feed/placements/snapshots. Audit-write rejection trigger may additionally prove GET never audits; source review proves no external provider calls.
- Run focused new and existing draft-edit/calendar/scheduling/route inventory tests, then repository-standard lint/typegen/typecheck checks. Native contention testing is unnecessary for this one-statement read under the existing Identity admission helper. Record actual commands/results without claiming UI/native/live-provider verification.

## Red-flag screen and accepted tradeoffs

No shallow forwarding query module; no raw persistence types exported; no independent copy of write eligibility; no new writers; one read API and one authoritative caption rule; no history-list sync; no multi-step query coherence obligation. Public `PublicationState` already exists; validate against its existing domain authority where available rather than create another exported state enum. If the repo has no runtime state list, keep one local validation set in this implementation rather than expand scope to a global state-framework refactor.

We accept one small correlated snapshot EXISTS and retention of the existing workspace lock in exchange for safe missing-current detection and current-membership admission. We accept that `state:"draft"` does not promise editability, because PATCH eligibility already depends on hidden history and can change immediately after a GET. We accept no source discriminator: callers need the authoritative current caption, and exposing storage source would enlarge the contract without enabling an authorized action.

## Next implementation step

Start with a failing bound create/PATCH/reload test and a stale-payload/current-snapshot test; implement the single repository projection and bind GET. This is a roughly45-minute slice. If details require a new action-policy framework, schema or full scheduled DTO, stop and re-scope rather than silently growing the package.
