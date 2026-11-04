# Candidate B: one detail reader with explicit caption authority

## Problem and grounding

At source `9e549f03`, `GET drafts` selects only placement id/state/reason/updatedAt (`infrastructure/repository.ts:listPlacements`), while PATCH returns revision but cannot reload caption. `application/draft-edit.ts` permits only exact unlinked saved payloads, safe draft metadata and absence of nine history families. Scheduling review creates an immutable current-revision snapshot even while placement state is `draft`; reschedule similarly creates a new current snapshot (`draft-edit-routes.integration.test.ts` demonstrates actual service flows). State alone therefore identifies neither authority nor editability. Calendar already joins snapshot on workspace + placement + currentRevision. Technical spec requires current membership and tenant admission in one transaction.

## Usage first

Reload a newly saved caption:

```ts
const detail = await readDraft(workspaceId, draftId);
// {id, state:'draft', revision:2, caption:'Edited', updatedAt:'…Z',
//  captionSource:'saved_payload'}
// A subsequent PATCH sends detail.revision as expectedRevision.
```

Read a reviewed or pending-reschedule placement through the same route:

```ts
const detail = await readDraft(workspaceId, reviewedPlacementId);
// {id, state:'draft', revision:2, caption:'Reviewed caption', updatedAt:'…Z',
//  captionSource:'current_snapshot'}
```

Transport is `GET /api/publishing/workspaces/:workspaceId/drafts/:draftId`, wrapped by existing `identityRoute(withPublishingErrors(draftReadHandler))`; envelope remains `{data,meta}`. The service returns domain detail, never Response/framework objects. No request body, origin mutation guard, key, cursor, or provider configuration is required. Readability is not permission to PATCH. No `editable`, `canEdit`, or reason-based capability is exposed; PATCH remains authoritative and may return 409 even after a successful GET.

## Shape

```ts
// contracts.ts
export type DraftDetail = Readonly<{
  id: string;
  state: PublicationState;
  revision: number;
  caption: string;
  updatedAt: string; // ISO UTC
  captionSource: 'saved_payload' | 'current_snapshot';
}>;

// composition.ts
export async function readDraft(workspaceId: string, draftId: string): Promise<DraftDetail> {
  throw new Error('not implemented');
}
// infrastructure/repository.ts; private storage facts never re-exported as wire DTO
async readDraft(draftId: string): Promise<DraftDetail> {
  throw new Error('not implemented');
}
// presentation/handlers.ts
export async function draftReadHandler(request: Request): Promise<DraftDetail> {
  throw new Error('not implemented');
}
```

Repository owns query and strict projection together: one SQL statement selects tenant-filtered placement fields, LEFT JOIN current snapshot by composite workspace/placement/revision, and correlated immutable-history existence. Select only snapshot `revision` and `caption`, never whole snapshot. Detect snapshot presence by nullable joined revision, never caption truthiness. Current snapshot always wins, including empty captions; never fall back to draftPayload when current snapshot is malformed. Do not query highest historical revision or independently load snapshot after placement.

When current snapshot is absent, permit payload authority only for exact saved payload `{caption:string<=5000,creativeVersionId:null,mediaId:null}`, state draft, approvedDigest null, automationRequested false, reason null, and no immutable history. Otherwise fail 409 with generic message. This is conservative recognition of the known saved representation, not a new write authorization API. Historical snapshot without a current match must fail closed, not show stale payload. No snapshot metadata or retained history leaks.

A small **internal representation helper**, e.g. `application/draft-storage.ts`, owns existing exact saved-payload validator and the nine-family `immutableHistoryExists(workspaceId,draftId): SQL` fragment. Move existing facts from draft-edit without changing their meaning; edit retains its own state/revision/write guards and lock ordering. Repository and edit consume the same existence expression. This avoids a second hand-synced nine-table list without creating a generalized policy framework. Helper exposes neither DTO nor editability. It is server-only; no public re-export.

Validate stored state against PublicationState, revision integer 1..2147483647 (a max-revision row may be readable though PATCH cannot increment), caption string length <=5000, and representable updatedAt; malformed data returns generic 409, no raw value in message/log. `captionSource` makes authority explicit without exposing provider/provenance internals. Omit media references, scheduledAt, reason, review tokens/digests, account/credentials, commands and provider options: caller needs only caption/revision reload.

`readDraft` uses existing `repositoryInWorkspace`: `requireActor`, then current membership admission and tenant read within `withWorkspaceMutation`. This existing helper takes a workspace row lock despite its name; it performs no durable write, provisioning, audit, cleanup, receipt, entitlement, or Creative/provider call. Do not call audit registration merely to read. Reusing admission avoids introducing Identity policy. `identityRoute` already supplies `Cache-Control: private, no-store` and `Vary: Cookie` on success/error; no application cache or public cache wrapper.

Handler parses/lowercases both UUID path components using PATCH conventions; malformed ids 400. Missing placement and foreign placement within an admitted workspace share 404. Missing/foreign workspace or revoked membership are masked by existing admission 404; unauthenticated 401. Exact query behavior can simply follow existing read handlers (unused query params do not influence output); do not introduce broad parser machinery.

## Alternatives and synthesis decision

**Plain-only reader:** expose `{id,state:'draft',revision,caption,updatedAt}` only for the exact PATCH-eligible saved representation, reject all historical/review/scheduled rows with 409. It is a viable smaller checkpoint that hides storage recognition but forces callers to discover another read path when selecting a reviewed draft; calendar has no caption. It also easily invites misuse as editability certification. Choose it only if checkpoint is explicitly narrowed to plain saved drafts.

**Chosen snapshot-backed detail:** same single service/route, one composite current-snapshot join and explicit source. It supports the placements existing drafts list already returns, hides source resolution from callers and never mislabels reviewed state=draft as editable. Extra complexity is local SQL/projection, not another endpoint, read mode, UI state machine, or a broad placement DTO. No graft from plain-only beyond exact validation of its payload branch.

Red-flag screen: no caller-coordinated load stages, new caches, duplicated writers, alternate endpoint, or transport types in application APIs. Shared representation facts remove hand-synced history lists. Preserve existing repository/composition/handler boundaries instead of adding a pass-through read service file. Three relevant files trace route → handler/composition → repository; the tiny helper is shared knowledge rather than an extra runtime stage.

## Files and bounded implementation partition

Under `/Users/mf/dev/fastlane-draft-edit-20261104/apps/web/src/`:

1. `modules/publishing/contracts.ts`: detail type.
2. `modules/publishing/application/draft-storage.ts` (new) and `draft-edit.ts`: extract exact existing storage facts, retain write behavior.
3. `modules/publishing/infrastructure/repository.ts`: one read query/projection; no list change.
4. `modules/publishing/composition.ts`, `presentation/handlers.ts`, existing `app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route.ts`: service/admission, path parse, GET export; preserve PATCH.
5. `modules/publishing/infrastructure/draft-read-routes.integration.test.ts` (new): actual bound GET route + real Identity + PGlite current schema. Add independent table-driven projection tests only if projection becomes a pure helper; avoid tests that merely mirror construction.

Proof partition: bound-route tests create → GET → PATCH → GET, exact keys/empty Unicode 5000 caption/max readable revision; owner/member, anonymous, removed member, foreign/missing placement, invalid ids, no-cache success/error; actual review/confirm/reschedule current caption beats deliberately stale payload and older snapshots; missing current snapshot with older history and malformed exact payload fail closed. Assert no durable table/placement changes and no provider/Creative calls across success and failures. Separate privacy assertion seeds sensitive snapshot/provider/provenance fields and asserts exact response allowlist. For the shared helper extraction rerun existing draft-edit portable suite, including each history family; do not broaden write policy. Existing route inventory + targeted typecheck/lint finish the checkpoint.

No native multi-connection race test is needed for this one-statement caption/revision projection under existing workspace admission lock. Add one only if implementation deviates into multiple placement/snapshot statements. Existing write concurrency tests remain relevant and unchanged.

## Tradeoffs and next step

We accept conservative 409 for unsupported/malformed representations in exchange for never guessing current intent. We accept the existing workspace read lock in exchange for established membership consistency. We accept a small source discriminator in exchange for truthful read semantics without editability promises. No schema/UI/provider/runner changes, new read framework, cleanup or audit feature belong in this checkpoint.

Start with the exact bounded DTO and bound GET route test; implement the one-statement repository read against that contract. Target a 45-minute checkpoint, and stop to rescope if helper extraction expands beyond existing storage facts.
