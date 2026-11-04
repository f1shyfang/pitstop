# Candidate A: one bounded workspace list, exact database keyset

## Problem

The existing `GET /api/publishing/workspaces/:workspaceId/drafts` exposes an unbounded array from `PublishingRepository.listPlacements()`. It selects every workspace placement, including non-draft states, and returns raw `reason`. The route ignores all query parameters. Keep the existing endpoint and all-state membership, replace its response with one bounded page, and remove the unbounded service/repository entry points. POST, PATCH and detail GET retain their existing contracts.

Caller search precedes the compatibility decision: `rg` across repository source finds the only production caller of `listPlacements` in `presentation/handlers.ts`; no production client consumes GET `/drafts`. `client/calendar-client.tsx` now consumes `/calendar`, and its test explicitly excludes `/drafts`. `infrastructure/bound-routes.integration.test.ts` is the sole old array assertion. Historical recovery documentation describes a former calendar caller, not the current tree. Therefore update that assertion and document the deliberate GET response change; do not add a parallel endpoint, opt-in query mode or legacy unbounded fallback. The design assumes no undocumented external client; that is an evidence limitation, not a claim that repository search proves external absence.

## Usage (caller's view)

```ts
// HTTP consumer: first page, no body and no mutation headers required.
GET /api/publishing/workspaces/00000000-0000-4000-8000-000000000001/drafts?limit=25
// Existing Identity envelope and headers remain:
{
  data: {
    items: [
      { id: "10000000-0000-4000-8000-000000000001",
        state: "draft", revision: 2,
        updatedAt: "2026-11-04T01:02:03.123456Z" }
    ],
    nextCursor: "<opaque token or null>"
  },
  meta: { requestId: "..." }
}

// The caller stores the token and sends it unchanged, using URLSearchParams.
GET /api/publishing/workspaces/:workspaceId/drafts?limit=25&cursor=<encoded-token>
// A valid workspace with no rows, or an exhausted continuation:
// { data: { items: [], nextCursor: null }, meta: ... }
```

```ts
// Existing handler: exactly one application query parse before service entry.
return listDrafts(parseDraftListQuery(new URL(request.url).searchParams, workspaceId));

// Composition owns current member admission and returns the complete page.
const page: DraftListPage = await listDrafts(query);

// Opening a result uses the existing detail endpoint; list metadata does not
// advertise editability. PATCH remains authoritative about eligibility.
GET /api/publishing/workspaces/:workspaceId/drafts/:id
```

Restart from the first page after creating/editing drafts or when freshness matters. The list includes every placement state, matching current behavior and the detail route's readable identity model. The endpoint name does not imply a `state = 'draft'` filter.

## Grounding: how the existing read works

`app/api/.../drafts/route.ts` wraps `draftsHandler` with `identityRoute(withPublishingErrors(...))`. The GET branch calls composition, whose `repositoryInWorkspace` calls `requireActor` then `withWorkspaceMutation(..., 'member', ...)`. Despite that helper's name, this is the existing read admission mechanism: `requireWorkspaceInTransaction` locks the workspace row before loading current membership, and repository SQL executes in that same transaction. Identity serializes the returned data and supplies `private, no-store`, `Vary: Cookie`, request IDs and its error envelope. Keep this shape and the lock; do not replace it with an unlocked read helper.

The placement table has UUID primary key, workspace UUID, integer `current_revision`, text state and non-null `updated_at timestamptz DEFAULT now()`. No timestamp precision limit exists in migration `0007_publishing.sql` or Drizzle schema; PostgreSQL may store microseconds. `repository.ts:listCalendar` already projects supported finite timestamps through SQL `to_char(... AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` and compares cursor values through `::timestamptz`. The new list follows that precision discipline rather than round-tripping timestamps through JavaScript Date. Calendar's range/timezone cursor contract stays independent.

## Shape

Public DTO additions in `contracts.ts`:

```ts
export type DraftListItem = Readonly<{
  id: string;
  state: PublicationState;
  revision: number;
  /** Canonical UTC instant with exactly six fractional digits. */
  updatedAt: string;
}>;
export type DraftListPage = Readonly<{
  items: readonly DraftListItem[];
  nextCursor: string | null;
}>;
```

This is an explicit redacted projection: no `reason`, caption, draftPayload, requestKey/digest, approvedDigest, creative/media/account/provider IDs, snapshot internals, execution records, command receipts or credential data. Selecting only these four columns prevents accidental leakage by spreading a row. Revision is useful stable metadata shared with detail; it grants no edit capability. No full count, workspace echo, filters, direction option or coverage metadata is needed.

```ts
// New application/draft-list.ts. Types are internal to Publishing server code;
// do not add them to contracts.ts or a public barrel.
type DraftListCursor = Readonly<{ updatedAt: string; id: string }>;
export type DraftListQuery = Readonly<{
  workspaceId: string;
  limit: number;
  cursor: DraftListCursor | null;
}>;
export type DraftListStoredRow = Readonly<{
  id: string;
  state: string;
  revision: number;
  updatedAt: string | null;
}>;

export function parseDraftListQuery(
  parameters: URLSearchParams, workspaceId: string,
): DraftListQuery { throw new Error('not implemented'); }

export function makeDraftListPage(
  query: DraftListQuery, rows: readonly DraftListStoredRow[],
): DraftListPage { throw new Error('not implemented'); }
// Cursor parse/encode, exact instant validation and row projection are private.

// composition.ts: one replacement for listPlacements, not an alias beside it.
export async function listDrafts(query: DraftListQuery): Promise<DraftListPage> {
  throw new Error('not implemented');
  // TODO authorize with repositoryInWorkspace(query.workspaceId), perform one
  // repository query, project/validate bounded rows and return complete page.
}

// Existing PublishingRepository; constructor continues to own workspace scope.
async listDrafts(query: Omit<DraftListQuery, 'workspaceId'>):
  Promise<readonly DraftListStoredRow[]> {
  throw new Error('not implemented');
}
```

The application module hides query validation, token format and page assembly behind two exports. It receives domain data, not Request/Response or Drizzle objects (boundary-discipline). Composition hides transaction/member admission. Repository owns SQL and derives workspace exclusively from its authorized constructor scope. This is a short existing route/handler → composition/application → repository flow, not a new port/service/factory hierarchy. Cursor helpers stay private, preventing a second caller-owned pagination implementation (minimize-reader-load; interface depth).

### Exact request contract

* Allow only optional singleton `limit` and `cursor`; reject unknown names and duplicate occurrences, including duplicated identical values.
* Default limit 50. Accept only canonical decimal strings `1` through `100`; reject 0, 101, negative, empty, whitespace, leading zeros, signs, exponent notation and fractions. No silent clamping.
* Parse workspace as UUID and normalize lowercase, following detail/PATCH path convention. Use supported PostgreSQL UUID representation for cursor IDs (32 hex digits with canonical hyphens, no RFC-version/variant constraint); stored IDs can include values outside Zod UUID's RFC version policy.
* An absent cursor means first page. Empty cursor is invalid. Cap encoded length at 512 before decoding; require canonical unpadded base64url, decoded valid UTF-8 and exact JSON object structure. Reject arrays, null, extra/missing keys, wrong types and unsupported versions. Round-trip canonical encoding to reject duplicate JSON keys, padding, alternate key order or noncanonical encoding.
* Payload, private to the application module: `{v:1,workspaceId,updatedAt,id}` in that order. Workspace must exactly equal normalized requested workspace. Do not bind limit: callers may change page size while retaining the same position.
* `updatedAt` must be canonical `YYYY-MM-DDTHH:mm:ss.ffffffZ`, real calendar time, year 0001–9999 and exact microsecond precision. Parse/compare using installed Temporal, never Date. Invalid/mismatched tokens produce the same generic 400 validation error. Token is opaque API data, not encryption or authentication; workspace admission and SQL tenant predicate remain authoritative, and harmless valid seek positions need not be signed.
* Validation error: PublishingError `VALIDATION_ERROR`, message `Draft list query is invalid.` → existing 400 Identity error envelope. Parsing occurs before actor resolution, so malformed requests may produce 400 even signed out, matching current calendar boundary order. A structurally valid request resolves actor (401 if missing; 409 if uninitialized) and current membership (404 for missing/foreign workspace). Valid member and owner both read.

### Query and page semantics

One select, workspace predicate mandatory, no joins:

```sql
WHERE workspace_id = :authorizedWorkspace
  AND (updated_at < :cursorUpdatedAt::timestamptz
       OR (updated_at = :cursorUpdatedAt::timestamptz AND id < :cursorId::uuid))
ORDER BY updated_at DESC, id DESC
LIMIT :limitPlusOne
```

Omit the seek clause on the first page. UUID ordering is PostgreSQL UUID ordering, never locale-sensitive JavaScript ordering. Project timestamp using the existing calendar SQL CASE: finite and within `[0001-01-01,10000-01-01)` → exact six-digit UTC text, otherwise null. Validate selected rows, including the lookahead, before returning a page; null/unrepresentable time, invalid state or invalid revision causes generic PublishingError `CONFLICT`, `Draft list is unavailable.` (409), with no stored content in its message. Revision is integer 1–2147483647. For state validation avoid adding an unchecked second enumeration: a local `satisfies Record<PublicationState, true>` validator table gives compiler-enforced exhaustive keys without changing settled detail logic. A future state addition must update this policy or fail typecheck.

Return first `limit` rows. `nextCursor` exists only when a lookahead row proves more rows; encode the last **returned** item's exact database time/UUID, not lookahead or Date serialization. Empty and exactly-limit terminal pages have null nextCursor. The DTO's timestamp is also exact, so there is one authoritative ordering instant, not synchronized display/cursor timestamps.

Continuation is weakly consistent because updatedAt changes: under no intervening writes, complete traversal yields each row once in deterministic order. New/edited rows can move above the seek boundary; refresh first page to observe them. Do not promise snapshots, monotonic edit versions between requests or complete concurrent traversal. Every request reruns authorization and database query; no server page cache or stored cursor/session. No writes, audit events, cleanup, receipt rows, jobs, provider calls or schema/index migration are introduced. Existing workspace row locking is retained, not counted as a durable read effect.

## Module map and changes

* `contracts.ts`: the two explicit DTOs only.
* `application/draft-list.ts`: pure parser, private cursor/instant/projector policy and page assembly.
* `infrastructure/repository.ts`: replace unbounded `listPlacements` with bounded `listDrafts` and exact timestamp selection.
* `composition.ts`: replace `listPlacements` with `listDrafts`; preserve `repositoryInWorkspace` admission. No audit registration is necessary solely for this read.
* `presentation/handlers.ts`: only GET branch and its import change. Existing route wrapper unchanged; POST/PATCH/detail behavior unchanged.
* `application/draft-list.test.ts`: pure validation/page rules; `infrastructure/draft-list-routes.integration.test.ts`: bound route + real PGlite/Drizzle + real Identity helpers; adapt one old bound-routes array assertion. An independently owned contract test should use HTTP/raw SQL expectations, not production cursor helpers.

## Synthesis decision

Candidate A recommends the bounded replacement as its base. Parent synthesis chooses among independent candidates; no other runner output was read or claimed here.

## Tradeoffs accepted

* We accept one intentional array-to-page response change in exchange for eliminating the unbounded path; no current production caller needs migration according to source search.
* We accept weakly consistent traversal in exchange for a stateless cursor and no schema or snapshot mechanism.
* We accept a bounded returned row count with a possible sort of all workspace rows in exchange for keeping this no-schema step small. There is no matching `(workspace_id,updated_at,id)` index today; do not claim bounded database scan cost.
* We accept a metadata-only list in exchange for a strict projection that never reads/synthesizes captions or snapshot content. Detail remains the single caption read model.

## Alternatives considered

1. New `/drafts/page` endpoint preserving old GET array. It hides the same query policy but exposes two ways to list and retains the original unbounded/privacy problem; no current consumer justifies it.
2. Stable `createdAt,id` pagination. It can avoid moves after edits but exposes a second ordering contract and fails existing newest-updated discovery expectations. Mutable-update ordering plus explicit weak consistency is more useful without new state.
3. Snapshot-backed list with caption and editability. It joins current snapshot authority and would duplicate detail/write eligibility policies to produce richer cards. That has a larger policy surface than bounded workspace discovery requires.

## Red-flag screen

No shallow configuration interface: two query parameters and one page. No temporal pipeline factories or pass-through services added. Storage/transport representations remain behind their owning boundaries. There is one list path and one timestamp representation; no legacy mode. The repository does not accept a second workspace authority. Private token functions cannot be imported by clients. Exhaustive state validator is compiler checked against the existing union rather than silently hand-synced. No new shared mutable state exists.

## Test predicates

1. More than 100 rows, timestamp ties and IDs intentionally out of insertion order: size bound, SQL descending total order, correct last-returned cursor, exhaustive static traversal with no duplicates or gaps, terminal/empty null cursor. Repeat with limits 1 and 100.
2. Insert raw SQL instants `.123456`, `.123455`, `.123001`, `.123000` plus identical timestamp ties; traverse at limit 1. Assert exact six-digit DTO timestamps and complete ordering. Millisecond Date cursor regression must fail this test.
3. Malformed/unknown/duplicate parameters and all invalid limit/token forms produce generic 400, no SQL content leaked. Reusing a valid workspace-A cursor in workspace B produces 400 without tenant data; forged valid seek positions never escape authorized SQL workspace.
4. Signed-out valid request 401; actor uninitialized 409; current member/owner 200; nonmember and missing workspace 404; revoke membership between pages then continuation 404.
5. Seed payload/caption/reason/requestDigest and provider-like secret sentinels; assert exact object key sets at envelope/page/item levels and absence of all sentinels. Invalid persisted state/revision/time fails closed 409 with generic message.
6. POST then first-page GET reflects persisted ID/revision, PATCH then first-page GET reflects revision/update ordering, existing detail/PATCH tests continue to pass. Do not assert snapshot consistency across mutations.
7. Compare all durable Publishing/Identity audit row counts before/after repeated GETs, including pages/errors, and assert no added audit/job/operation/receipt rows. Provider environment remains absent.
8. Existing Identity cache/privacy/request-id headers and error envelope remain present. Existing POST creation response/idempotency and detail/PATCH contracts remain unchanged.

## Open questions and risks

Could an undocumented external consumer depend on the old array despite zero current source callers? If evidence appears, resolve migration before shipping rather than adding a permanent second list. No other design decision requires user input.

## Next implementation step

Write independent route contract tests for pagination/precision/privacy against raw seeded PostgreSQL rows, then implement the small application policy and bounded repository query against this sketch.
