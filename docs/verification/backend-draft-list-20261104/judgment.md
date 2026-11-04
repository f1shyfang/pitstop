# Independent bounded draft-list judgment

Verdict: GO with candidate A, narrowed to three metadata fields. No blocking design issue remains. This is independent same-model-family judgment, not provider diversity or implemented acceptance. Only this artifact was written; repository/source/DB stayed read-only.

## Scores

0 missing, 1 partial, 2 explicit and viable.

| Criterion | A | B |
|---|---:|---:|
| Bounded deterministic precision-correct traversal | 2 | 2 |
| Caller compatibility and smallest API | 2 | 1 |
| Tenant/auth/privacy/read-only behavior | 2 | 2 |
| Strict bounded cursor/query validation | 2 | 2 |
| Meaningful tests and honest mutable-page semantics | 2 | 2 |
| Total | 10/10 | 9/10 |

Independent production-source search confirms only handler→composition→repository listPlacements calls and no current client GETdrafts consumer. Accept an intentional array-to-page response change and adapt the existing bound-test array assertion. External undocumented consumers remain an evidence limit. B's Link adaptation and null reason compatibility key add machinery while still changing exhaustive old-client semantics. Do not add a second endpoint, opt-in legacy mode or unbounded fallback. Revision belongs in detail; it is unnecessary for opening list items.

## Frozen DTO and symbols

```ts
type DraftListItem = Readonly<{
  id: string;
  state: PublicationState;
  updatedAt: string; // YYYY-MM-DDTHH:mm:ss.ffffffZ
}>;
type DraftListPage = Readonly<{
  items: readonly DraftListItem[];
  nextCursor: string | null;
}>;
```

GET `/api/publishing/workspaces/[workspaceId]/drafts` returns existing Identity envelope `{data:{items,nextCursor},meta:{requestId}}`. It includes all placement states as before. Exact three-key items: no reason/null placeholder, revision, caption, payload, creator, request/approval/credential/provider/snapshot data. No editability promise. POST/PATCH/detail contracts stay unchanged.

- DTOs only in contracts.ts.
- New application/draft-list.ts owns `DraftListQuery`, `DraftListStoredRow`, `parseDraftListQuery(parameters, workspaceId)` and `makeDraftListPage(query, rows)`; private cursor/time/state helpers. Query is `{workspaceId,limit,cursor:{updatedAt,id}|null}`. Stored row is `{id,state,updatedAt:string|null}`. No revision in either.
- Composition `listDrafts(query): Promise<DraftListPage>` replaces listPlacements; fresh `repositoryInWorkspace` member admission and same transaction, repository call, page assembly. Do not register audit for this read.
- Repository `listDrafts(query: Omit<DraftListQuery,"workspaceId">): Promise<readonly DraftListStoredRow[]>` replaces the unbounded method. Authorized constructor scope supplies workspace, never a second SQL tenant authority.
- Existing draftsHandler GET parses URL query once then calls listDrafts; existing route wrapper remains. Remove old unbounded production entry points, do not keep aliases.

## Exact parser/cursor/errors

Only singleton optional limit/cursor; reject all duplicates and unknown names. Default50; canonical ASCII decimal1..100 only, no empty/sign/space/leadingzero/fraction/exponent/clamp. Validate and lowercase workspace UUID. Accept canonical-hyphen hexadecimal UUIDs across all128bits for workspace, stored IDs and cursor IDs; do not impose RFC version/variant bits. HTTP uppercase path may normalize; encoded cursor is canonical lowercase.

Cursor encoded length1..512 before decoding; canonical unpadded base64url, bounded decoded bytes, strict valid UTF8, exact JSON shape/key order, no extra/missing/duplicate keys or unsupported version. Private payload `{v:1,workspaceId,updatedAt,id}` in that order; round-trip canonical encoding must equal token. Bind normalized workspace exactly, not page limit. IDs/time have canonical spelling. Use Temporal to validate real date/time and require exact `YYYY-MM-DDTHH:mm:ss.ffffffZ`, year0001..9999, microsecond precision; canonical Temporal output must match, preventing leap-second/alternate spelling normalization. Never pass cursor time through Date.

All query/cursor invalidity: PublishingError VALIDATION_ERROR `Draft list query is invalid.`→400. Structurally valid queries then follow existing actor401/uninitialized409/current-workspace404 policy. Parser-before-auth is consistent with calendar and leaks no tenant data. Unsupported selected stored row: CONFLICT `Draft list is unavailable.`→409, no row/raw token values in messages. A cursor is opaque, not encrypted or authorization; signing/expiry/secrets/server storage are unnecessary for a bounded same-tenant seek.

## SQL and page semantics

One SELECT, WHERE workspace_id=authorized scope, optional native tuple boundary `(updated_at,id) < (:updatedAt::timestamptz,:id::uuid)`, ORDER BY updated_at DESC,id DESC, LIMIT limit+1 (at most101). No joins/history scans. Use exact UTC SQL to_char with six US digits, guarded by isfinite and supported year range; unsupported time projects null and fails page validation. Do not fetch Date or round to milliseconds. Validate every selected row including lookahead for supported state, canonical allbits UUID and exact time; compiler-exhaustive local state validator is appropriate without refactoring other state logic.

Return first limit rows. Only lookahead proves nextCursor; encode last returned exact time/id, never lookahead. Empty/exact-limit final pages have nextCursor null. Do not JS-sort UUIDs/timestamps; PostgreSQL ordering is authoritative. Bounded trusted calls must not reach SQL with unchecked limit: composition/repository validates normalized invariants or defensively bounds admission before query; TS number alone does not prove1..100. Keep validation small, not a new generic query framework.

Retain fresh Identity member/workspace lock on every request; tenant filter mandatory regardless of cursor contents. Existing private,no-store/Vary Cookie/error/request-id behavior remains. No audit, cleanup, receipt, feed, placement timestamp, provider call, cache or schema/index. Bounded rows/response do not imply bounded scan cost: current schema lacks a matching ordering index. Pagination is weakly consistent across updatedAt mutations; static data traverses exactly once, mutations may move rows across seek boundaries. Refresh first page for freshness. No snapshot/exhaustiveness guarantee under edits.

## Ownership and proof

One implementation owner: DTO/application/parser/composition/repository/handler and focused parser/bound tests; adapt existing bound-routes assertion. Independent owner: separate contract test and one small native precision test, no overlapping source/test files. Root alone starts/stops and leases attested isolated PG17. No schema/UI/provider/detail/PATCH policy changes.

Required proof: >100 seeded rows, defaults/max/limits1and100, ties out of insertion order, complete static traversal/no duplicates/gaps/terminal cursor; submillisecond `.123456/.123455/.123001/.123000` and exact ties at limit1; raw SQL order expected independently of production cursor helpers; non-RFC UUID bit patterns; all malformed/duplicate/unknown/oversize tokens and wrong-workspace cursor400; auth/member/revocation/tenant masking; exact redacted keys and secret sentinels absent; finite/infinite/out-of-range stored timestamps fail closed, including lookahead; POST/PATCH then refreshed first-page freshness without asserting mutable snapshot continuity; repeated GET/errors leave durable counts and placement values unchanged. Keep no-cache/request-id/envelope assertions and existing writer/detail regressions.

One native static traversal case is justified by this increment's central PostgreSQL-driver/microsecond/UUID contract: real repository+page policy+Identity transaction admission on attested isolated DB, page size1, compare all IDs/time boundaries with native raw SQL. This is precision/driver proof, not a new concurrency suite or live identity proof. If unavailable, explicitly leave native precision unverified rather than label skips passes. No extra native races are required.

Preserve missing-capability/boundedness baseline-red, run focused then affected Publishing/migration/type/lint checks and exact-head CI before merge. The small new module and deliberate response change are the entire increment; no framework, compatibility branch, index migration or provider expansion.
