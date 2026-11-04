# Independent draft-detail judgment

Verdict: bounded implementation GO with candidate A as the base. Graft B's explicit joined-revision presence check, exact privacy allowlist and malformed-current-snapshot tests. Do not add captionSource or refactor the settled draft-edit command. This is independent same-model-family judgment, not provider diversity or feature verification. Only this design artifact was written.

## Scores

0 missing, 1 partial, 2 explicit and viable.

| Criterion | A | B |
|---|---:|---:|
| Truthful caption/revision authority | 2 | 2 |
| Current auth, tenant, no-cache/privacy | 2 | 2 |
| Narrow reuse; no mutation/write-policy drift | 2 | 1 |
| Meaningful reload/PATCH/review/malformed proof | 2 | 2 |
| Bounded implementation | 2 | 1 |
| Total | 10/10 | 8/10 |

B is safe but conservatively imports write eligibility and changes a verified writer solely to share representation facts. Its extra source field exposes storage classification without enabling a requested action. A answers the actual reload need with one read query and no write-policy coupling. No candidate is approved to infer editability from state or this detail response.

## Exact contract

In `contracts.ts`:

```ts
export type DraftDetail = Readonly<{
  id: string;
  state: PublicationState;
  revision: number;
  caption: string;
  updatedAt: string;
}>;
```

Exactly these five keys, including empty captions. No captionSource, editable/allowedActions, reason, media/account IDs, schedule, digest, review author, provenance, raw payload, command receipt or credentials. A successful read is not PATCH authorization and is not approval/publication evidence.

Names: composition `getDraftDetail(workspaceId, draftId): Promise<DraftDetail>`; repository `getDraftDetail(draftId): Promise<DraftDetail>`; handler `draftDetailHandler(request)`. Add GET to the existing `/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route.ts`, preserving PATCH. No new application query layer. Use `identityRoute(withPublishingErrors(draftDetailHandler))` without mutation guards. Parse/lowercase both UUID path values using the existing PATCH convention; malformed IDs are 400. No body, command key, read mode, pagination or query-option machinery.

Composition calls the existing `repositoryInWorkspace(... )()` convention: current actor, real member workspace admission/lock, then the scoped repository read in the same supplied transaction. No author-only restriction. Unauthenticated401, absent/revoked/foreign workspace404, and absent/foreign target404 follow existing Identity masking. Do not register/write audit simply to read.

## Caption authority and fallback decision

One tenant-scoped SELECT returns placement metadata, optional current snapshot caption/revision, and a correlated snapshot-history EXISTS. LEFT JOIN is on workspace + placement + exact currentRevision, never max revision or placement ID alone. Detect a joined snapshot by its nonnull revision, not caption truthiness. Caption and revision therefore share one statement snapshot.

Apply these rules in order:

1. Missing scoped placement is404. Validate known PublicationState, integer revision1..2147483647, and representable updatedAt. A max revision remains readable even though PATCH cannot increment it.
2. Current snapshot exists: use its caption only, even for state draft or empty caption. Ignore stale/malformed/secret-bearing draftPayload. Require caption to be a string with length<=5000. A malformed current snapshot is409; never fall back to another snapshot or payload. Reading text does not require validating its execution digest, provenance, media readiness, approval or retention expiry.
3. Current snapshot absent but **any snapshot history** exists:409. This prevents selecting an old immutable caption or pretending a missing current immutable revision is a plain saved draft.
4. No snapshots: payload is readable only for state draft, approvedDigest null, automationRequested false, reason null and exact saved-only JSON keys caption/creativeVersionId/mediaId, bounded string caption and both references null. Unknown/missing keys, arrays, linked references, non-string caption or unsupported flags are409.

This deliberately chooses A's broader **read** semantics: a snapshot-free exact saved representation with job-only/attempt/reservation/feed history may still expose its persisted caption to an authorized member, while PATCH rejects it. Such operational history contains no competing caption authority. We are returning saved text, not certifying editability or execution safety. Test this distinction explicitly. Do not graft B's nine-table write exclusion into the reader or extract a shared helper merely to make GET and PATCH eligibility identical. If the product later needs an editability/action contract, scope that separately around all nine histories and current authorization.

Use one private local projection/validation helper in repository.ts if useful. No exported row types or generic policy framework. The existing PublicationState type has no runtime enum; a small private validation set is acceptable here, without refactoring lifecycle.ts. Timestamp must become a finite UTC ISO string; accept expected Date storage values only when valid and year1..9999, otherwise409 before serialization. Never include raw malformed data in error messages/logs or spread persistence objects into the response.

## No cache or durable effects

Preserve identityRoute's `Cache-Control: private, no-store` and `Vary: Cookie` on success and errors; add assertions rather than a new cache wrapper. No application cache, entitlement/Creative/provider calls, user provisioning, cleanup, review expiration, audit registration/write, command receipt, timestamp/revision update, feed allocation or other durable write. Existing workspace lock is admission/consistency, not a durable mutation. Other than adding the read route/API, leave list and PATCH behavior unchanged.

## Ownership and bounded proof

Implementation owner: contracts.ts, composition.ts, infrastructure/repository.ts, presentation/handlers.ts and existing draft route, plus one `infrastructure/draft-detail-routes.integration.test.ts`. Independent proof owner may own only a separate `infrastructure/draft-detail-contract.integration.test.ts`; no overlapping writers. No schema/migration, UI, provider, draft-edit helper or auth-runtime edits.

Required portable bound-route tests use external Clerk stub plus real current Identity DB admission, actual persistence and the required current canonical Publishing schema:

- Actual POST→GET→PATCH→GET, exact DTO/caption/revision and preserved PATCH semantics; owner/other member; no providers configured; empty and5000-unit Unicode captions; max readable revision.
- Current snapshot beats stale/secret payload; actual review→confirm→reschedule reads exact current snapshot rather than original payload/older revision. State draft with a snapshot reads successfully while PATCH409. Snapshot-free job-only history reads exact saved text while PATCH409.
- Missing current snapshot with historical snapshots409; malformed current caption never falls back; malformed plain payload, unknown state, invalid revision/timestamp409. Canonical constraints may prevent some impossible corruption fixtures: test feasible malformed rows and projection boundaries without inventing an impossible canonical database.
- Anonymous401, removed member/foreign/missing404, malformed path400, UUID canonicalization, and private/no-store/Vary Cookie on both success/error. Exact five-key allowlist with seeded sensitive data proves redaction.
- Before/after repeated successful and rejected GET, assert unchanged placement/snapshots/reviews/jobs/holds/commands/feed/audits. Do not call expired-review cleanup on GET; an expired row must remain byte-equivalent. Source review confirms absence of owner/provider effects.

Preserve a baseline-red reload/current-snapshot regression proving missing capability. Run focused new tests plus existing draft-edit/calendar/scheduling/route inventory, types and lint over all touched files, then exact-head CI before merge. A new native read-race suite is **not required** for one composite SELECT under the existing Identity transaction lock. Reassess only if implementation becomes multi-statement or uncovers genuine coherence uncertainty. Portable Identity tests do not imply live Clerk/browser auth; no UI/provider/production completion claim.

Target roughly45minutes. If this grows into full placement detail, editable policy, shared writer refactor or schema work, stop and rescope. This judgment supersedes B's six-field DTO/all-history fallback/helper extraction and fixes A's exact fallback choice as an intentional read contract.
