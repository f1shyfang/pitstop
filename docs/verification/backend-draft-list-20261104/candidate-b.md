# Candidate B: bounded array response with HTTP continuation

## Problem

Preserve the existing `GET /api/publishing/workspaces/:workspaceId/drafts` JSON shape while bounding every request. Existing production usage is only `draftsHandler` → `composition.listPlacements` → `PublishingRepository.listPlacements`; a repository-wide source search found no UI/API client GET consumer. `infrastructure/bound-routes.integration.test.ts:118` explicitly asserts `data` is an array. The path currently lists all placements, not only state=draft; silently adding a state filter would lose existing scheduled/published records. The repository currently orders only updatedAt descending, selects raw reason, and has no LIMIT. The shared `identityRoute` always returns `{data,meta:{requestId}}` and already supplies private/no-store, Vary Cookie, and request ID/error policy.

Checklist: Ground complete; sketch complete; synthesis belongs to orchestrator; implementation and scrap out of this runner's scope. Read apps/web/AGENTS.md and installed Next route handler guide; native Request/Response route handlers are supported and GET caching is opt-in.

## Usage (caller's view)

Existing consumers keep their body handling:

```ts
const response = await fetch(`/api/publishing/workspaces/${workspaceId}/drafts`);
const { data: placements } = await response.json();
// placements is still an array, now at most 50 entries by default.
```

A new consumer follows the server-generated Link header. This call site is proposed usage, not an existing production client:

```ts
const response = await fetch(`/api/publishing/workspaces/${workspaceId}/drafts?limit=25`);
const { data: items } = await response.json();
// Link: </api/publishing/workspaces/UUID/drafts?limit=25&cursor=OPAQUE>; rel="next"
const nextUrl = parseNextLink(response.headers.get("Link")); // caller's standard Link parser
// Absent header means exhaustion. Do not decode cursor or infer it from updatedAt.
```

Refresh starts again from the first URL. A continuation reauthorizes membership and reads current committed state; it is not a snapshot. An updated placement can move before the boundary and be missed in the continuation, or move behind it and be seen again. Fresh traversal reconciles writes.

## Shape

One endpoint, one body shape, bounded unconditionally. GET accepts only `limit` and `cursor`; POST/PATCH/detail unchanged. Default limit 50, max 100; strict ASCII integer spelling `1..100`, no sign/space/leading zero/decimal/exponent. Reject duplicate keys (even same value), unknown keys, empty cursor, cursor longer than 512 characters, malformed base64url/noncanonical encoding, invalid JSON/extra payload keys/unknown version, invalid UUID/time, or cursor bound to another workspace. Normalize workspace UUID lower case; cursor UUID validation must accept all 128-bit PostgreSQL UUID values, not only RFC-version UUIDs. Return PublishingError VALIDATION_ERROR with fixed `Draft list query is invalid.` → HTTP400. Malformed workspace path is also 400. Do not echo input/cursor values.

```ts
// contracts.ts: serializable summary only; source storage rows never escape.
export type DraftListItem = Readonly<{
  id: string;
  state: PublicationState;
  reason: null; // compatibility key; never serialize arbitrary stored reason text
  updatedAt: string; // existing millisecond UTC ISO display representation
}>;

// application/draft-list.ts: pure parser, private cursor encoding and projection policy
// Only normalized domain query crosses the composition boundary.
export type DraftListQuery = Readonly<{
  workspaceId: string;
  limit: number;
  after: Readonly<{ updatedAtExact: string; placementId: string }> | null;
}>;
export type DraftListPage = Readonly<{
  items: readonly DraftListItem[];
  nextCursor: string | null;
}>;
export function parseDraftListQuery(params: URLSearchParams, workspaceId: string): DraftListQuery;
export function makeDraftListPage(query: DraftListQuery, rows: readonly DraftListStoredRow[]): DraftListPage;
// Stored row type is private to Publishing's server slice (no public barrel export).
export type DraftListStoredRow = Readonly<{
  id: string; state: string; updatedAtExact: string;
}>;

// composition.ts: member authorization + current-member lock + workspace transaction
export async function listPlacements(query: DraftListQuery): Promise<DraftListPage>;

// infrastructure/repository.ts: DB work and exact timestamp extraction
class PublishingRepository {
  async listPlacements(query: Pick<DraftListQuery, "limit" | "after">): Promise<DraftListStoredRow[]>;
}

// presentation/handlers.ts
export async function draftListHandler(request: Request): Promise<DraftListPage>;
// existing draftsHandler becomes POST-only in route use; its create body is unchanged.
```

`application/draft-list.ts` owns cursor version/shape, normalization, row validation, and whitelist projection. Use private helper types/functions for cursor payload; do not create a shared generic cursor framework. Page assembly validates database state is in PublicationState and timestamps/IDs are valid, otherwise fixed PublishingError CONFLICT `Draft list is unavailable.` →409. No raw corrupt row/details in output/logs.

Cursor is unpadded canonical base64url JSON `{v:1,w:normalizedWorkspaceId,t:exactUtcTimestamp,i:normalizedPlacementId}`. Strict decode/encode roundtrip, exact keys and types, canonical six-digit UTC timestamp within years 0001..9999, maximum decoded bytes before JSON parse. Temporal.Instant validates real dates and microsecond precision; do not use Date to normalize or compare boundaries. Cursor is opaque to clients, not encrypted or authorization: it contains only workspace/id/time, no captions, provider data, credentials, or raw reason. No secret/key rotation requirement; a member crafting a valid boundary can only select another bounded page in the same authorized workspace. Cursor is not limit-bound; callers may change page size. No cursor expiry, total count, server cursor storage, or snapshot allocation.

SQL selects exactly id, state, and
`to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updatedAtExact`.
WHERE workspace_id = authorizedWorkspace and, when after is present,
`(updated_at,id) < ($exactTimestamp::timestamptz,$placementId::uuid)`.
ORDER BY updated_at DESC,id DESC; LIMIT limit+1. Use parameterized SQL; compare native timestamp/uuid, never formatted text or Date. Derive cursor from last emitted raw row, never extra row or display projection. At most 101 rows return from DB. Keep no joins and no state/history/media eligibility scan. The existing schema has no matching ordering index; this bounds results/memory/response, not scan cost. No schema change in this slice.

DTO updatedAt may preserve the current three-digit ISO format using Date only after exact boundary has been retained; the cursor must always use the untouched exact string. This separation makes rows sharing a millisecond but differing in microseconds traversable.

Route GET adapts domain page into legacy array response plus one Link header. Keep the shared `identityRoute` unchanged. A request-local closure captures `nextCursor` while `identityRoute(withPublishingErrors(...))` returns `page.items`; after that wrapper returns successfully, set Link on the native Response when nextCursor is non-null. Never store continuation in module state. Construct a relative URL from normalized workspace + fixed drafts path + URLSearchParams containing limit and cursor; do not reuse arbitrary user query parameters or Host. Do not add Link to failures. Header generation belongs in the GET route/presentation seam; service knows no HTTP headers. Existing POST binding continues guardMutation + draftsHandler. This preserves shared error/cache headers without duplicating Identity implementation or changing unrelated endpoints.

Authorization is unchanged: requireActor, then repositoryInWorkspace → withWorkspaceMutation(actor,workspace,"member",callback), retaining the current-member lock on every page. No session →401; workspace missing/nonmember retain existing Identity404 behavior. Foreign-workspace cursor →400 independent of row existence. No durable audit, feed, commands, snapshots, jobs, or timestamps are written by reads. No draft payload, caption, request key/digest, creator, revision, approval, snapshot, media/account/credential/provider error, or raw reason text is selected or returned. reason is always null, retaining its nullable key without leaking arbitrary historical text.

Interface depth: the one domain list call hides authorization, database bounds, ordering/precision, pagination and redaction. The HTTP consumer must understand Link traversal; that is the compatibility cost. Three existing layers are justified by transport policy, workspace policy, and storage knowledge; no additional pass-through repository port or pagination service.

## Synthesis decision

Independent candidate B recommends array + Link because the only asserted existing consumer expects an array. It does not claim arbitrary legacy clients still retrieve all rows: preserving exhaustive unbounded behavior is incompatible with bounding every request. Synthesis may instead deliberately migrate the array contract to a Page envelope because there are no production consumers in this checkout; that is a contract change, not strict backwards compatibility.

## Tradeoffs accepted

- Accept header-aware new clients in exchange for preserving the existing JSON data-array shape and one list endpoint.
- Accept bounded first-page semantics for old callers in exchange for eliminating the unbounded fallback.
- Accept reason=null in exchange for a strict privacy guarantee without adding a new reason taxonomy.
- Accept weak consistency and possible full-table sort in exchange for no read state, immutable traversal log, or schema migration.

## Alternatives considered

1. `{data:{items,nextCursor},meta}` using existing Page type: deepest/simple client capability and aligns calendar/feed style; loses array-body compatibility explicitly exercised by bound-routes test. Strong preferred alternative if orchestrator authorizes a contract migration.
2. `?page=true` or a new `/drafts/page` endpoint: keeps original body and can return envelope but preserves two ways to list; keeping the original unbounded defeats the task, bounding it still changes legacy semantics, and dual response modes force conditional caller/types forever. Reject.
3. Offset/page-number pagination: short wire format but omits/duplicates unchanged neighbors under insert and cannot express exact stable tie boundary; exposes more reconciliation work with no compatibility advantage. Reject.

Red-flag screen: no alternate list interface; no duplicated durable state; no schema internals exported publicly; no HTTP types in service; no caller-coordinated load/filter/save; cursor shape owned in one pure file. The route closure is request-local transport adaptation with a reason (preserve shared wrappers); it is a small cost that disappears if envelope migration is chosen. Contract keys and accepted params come from one parser/projection, not synchronized allowlists in route and repository.

## Open questions and risks

- Can synthesis explicitly accept changing the array body given no production GET consumer in the checkout, enabling the simpler envelope candidate?
- Do external undocumented clients require raw reason semantics? This candidate prioritizes privacy and preserves only its nullable key.
- Will observed workspace volume later require `(workspace_id,updated_at DESC,id DESC)`? The bounded response is truthful without promising bounded query latency.

## Test predicate

Independent route integration tests use actual PGlite/drizzle + migrations and real Identity wrappers, not mocked repository pagination. Seed >100 workspace rows plus foreign rows. Assert default50/max100, exactly limit+1 storage fetch where SQL assertion is practical, full static traversal yields every ID once in exact updated_at DESC,id DESC order, last Link absent, empty array terminal, explicit no-store and request ID, and legacy data array shape. Assert malformed/duplicate/unknown/empty/oversized params and cursor version/workspace/date/UUID/canonical encoding →400 with fixed safe message. Cursor foreign-workspace fixture must contain a real foreign ID and still disclose no data.

Essential precision regression: rows at `2026-11-04T01:02:03.123001Z`, `.123002Z`, `.123999Z`, tied exact timestamps with distinct UUIDs, plus `.124000Z`; page size1 traversal must match native SQL tuple order and retrieve all exactly once. Inspect decoded cursor in tests only to assert six-digit exact emitted boundary; public updatedAt may intentionally collide at millisecond precision. Mutate emitted and un-emitted rows between pages, verify documented weak semantics and fresh first page reflects writes; do not assert snapshot continuity.

Seed caption/raw reason/provider error/token-like secrets into excluded fields and assert none appears in body or Link; all reason keys null. Unknown stored state/infinite/out-of-range timestamp produces sanitized409 without row leakage. No-auth401 and nonmember/membership removal between pages404; retain actual current-member lock regression. Snapshot durable table row counts before/after GET; no extra audit/feed/commands/jobs/placement changes. Existing POST/PATCH/detail suites unchanged, bound-routes legacy array assertion remains valid.

## Next implementation step

Write the actual-route precision and boundedness regression first, then fill the parser/page projection and repository query against that predicate after orchestrator synthesis.
