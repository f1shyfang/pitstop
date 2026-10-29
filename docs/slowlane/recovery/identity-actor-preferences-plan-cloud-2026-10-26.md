# Identity actor preference null-selection conformance plan

Date: 2026-10-26. Independent GPT-6.1 Sol medium planning. Actual source inspected at master `a704a97197db81d9fbe67cfb6be7804e77c55194`, against accepted application `ac1558c`. Recheck the exact application pin before source work.

**Doc-only proposal pending separate independent plan review and explicit root source GO.** No implementation, tests, database/provider/network calls, target grant, schema change or commit is authorized. Root coordinates Identity/shared contracts and later execution. The unresolved original Identity successor access request remains preserved; no replacement chat is created. Accepted invitation `02b75e09ee849b3383e0afc88eb93687181eb0d5` and owner-provenance `e4fffc65c6ea4c5b06878b39b38f724128d55806` stay untouched.

## Concrete public behavior gap

The actual PATCH `/api/identity/me/preferences` route accepts a strict body containing positive version and optional nullable selectedWorkspaceId, authenticates through requireActor, and calls `updateActorPreferences(getDb(), actor, input)`. It already applies existing mutation/body guards. No route change is needed.

`application/preferences.ts:updateActorPreferences` validates membership only for a nonnull selection. Explicit null therefore succeeds with active memberships, provided the preference version matches. The Identity tech-spec endpoint contract permits null only when the actor has no memberships. Bootstrap subsequently repairs that selection and increments version again. This is API/persistence conformance, not a workspace authorization bypass.

## Exact two-file source scope

1. `apps/web/src/modules/identity/application/preferences.ts` — ONLY `updateActorPreferences`, with the necessary existing membership query and validation branch.
2. NEW `apps/web/src/modules/identity/application/actor-preferences.postgres.integration.test.ts`.

No other source or fixture changes. Preserve existing bootstrap preference concurrency, invitation, provenance, native, validation and API fixtures byte-for-byte; record/compare their source hashes. No shared service capability/context/API changes, Workspace edge, route/client/schema/migration change, financial authority or provider activation. Any additional file/region requires a separate scope decision.

## Bounded application contract

Within the existing transaction and after the existing preference-version check, an explicit `input.selectedWorkspaceId === null` must query whether ANY persisted membership exists for `actor.userId`, bounded to one row. With a membership, reject using the existing API validation-error convention; confirm exact IdentityError code/status from the existing shared implementation during source review. Do not expand shared error contracts.

Reject before updating any preference field. A mixed null/timezone/region request must leave selection, timezone, region, version and updatedAt unchanged. Preserve stale-version conflict precedence and its current error behavior, nonnull membership validation, omitted-selection behavior, final version CAS, return shape and successful one-step version increment. Explicit null remains permitted for an actor with no memberships at this query snapshot, including an already-null selection.

This is a membership-snapshot rule for the preference update. It does NOT establish a durable invariant across concurrent membership insertion or all later time. Membership created after this observation remains possible; bootstrap retains its repair responsibility. Do not add actor-wide membership serialization, a membership lock, Workspace authorization/fencing, a preferences-to-Workspace lock edge or an attempt to repair other users' selection.

Nonnull selection versus concurrent membership removal is a separate lock-design concern and outside this package. Do not bundle it with this fix: bootstrap already retains a preference row lock and can perform selected-workspace FK checks, so new cross-table lock discipline requires independent analysis. Do not claim the null branch closes that broader race.

## Actual offline and native validation

The new native fixture invokes actual exported `updateActorPreferences` with real postgres-js/Drizzle AppDb and its genuine AppTx. The actor is a synthetic authenticated Actor at the existing application boundary; this does not prove Clerk session authentication. Do not fabricate requireActor/provider success or an authorize-true database adapter. The method is actor-scoped, not a service-job method: do not introduce a service capability merely for the test.

Use canonical rows and preserve all constraints. Required controls:

- Active owner membership and ordinary member membership both deny explicit null. Include one case with membership outside any initial-page assumptions; the query checks any membership, not current selection or owner status.
- Whole-row equality on denial, including mixed null/timezone/region input. Verify no audit/outbox/other actor row is changed. The method currently emits no preference audit; this plan does not invent one.
- No-membership explicit null succeeds and increments version exactly once; already-null and nullable region remain supported. Missing preference row retains existing conflict behavior.
- Omitted selectedWorkspaceId preserves selection while legitimate timezone/region edits succeed. Authorized nonnull selection succeeds; foreign/nonmember selection retains its existing denial and atomicity.
- Stale version retains existing conflict precedence, including an explicit null request that would otherwise be invalid.
- Actual two-client same-version CAS contention produces one successful update and one conflict, not a lost update. Hold the genuine preference row through an independently owned fixture transaction; observe actual waiter PID/query and `pg_blocking_pids`, then release it. No timing-only concurrency assertion. Use a valid membership/selection baseline so the null guard does not short-circuit the CAS being tested. Preserve full final-row/version assertions.
- Explicit caller-controlled failure of a transaction containing staged fixture work does not count as proof that this method accepts supplied AppTx: it opens its own transaction by design. Test its actual atomic error paths; do not fake a supplied-transaction API.

Pure offline controls in the new file validate malformed/missing native configuration without opening any socket. Existing Identity validation/API suites and bootstrap-versus-preference concurrency fixture are unchanged root-scheduled regressions, not author execution grants. Root may run them only in its coordinated window. A skipped native suite or synthetic guard test is not native SQL evidence.

## Canonical fixture and strict target guards

Proposed dedicated fresh target `slowlane_test_identity_actor_preferences_20261026`, subject to root's later exact reservation/grant. Never share Metadata Stage B, prior Identity/provenance/invitation targets, application/combined targets or production databases. No fallback environment URL, .env loading, production config read or automatic target reset/drop.

Before connection/DDL, pin exact source/dependency/tool versions and actual canonical 0000–0002 migration bytes using explicit SHA256 values copied only after independently checking the files. Reuse only the reviewed unique-owned-schema qualification adaptation required by 0002 public references, retaining canonical defaults, constraints, FKs, indexes, functions and triggers. Do not claim executed SQL is byte-identical when adapted. No reduced invented tables. Any extra transformation is HOLD for review. Never import a Vitest fixture to reuse helpers.

Root supplies fresh database name/positive OID and independent raw server address/CIDR, server port, postmaster-start identity, session_user/current_user/database owner, PostgreSQL 180006 and expected empty profile. Compare the actual observed raw strings directly; preserve `/32`, never append a second CIDR suffix or strip it. Distinguish literal client loopback endpoint/host port from server NAT identity; observed fields are never connection selectors.

Reject password-bearing URLs, query/fragment/service/options/socket/encoding overrides, ambiguous target/role and missing/wrong opt-in before constructing or dispatching a connection. Do not log credentials/URLs. Verify the target profile BEFORE creating the owned schema; testing only a newly created empty schema is insufficient. Guard every client/observer/cleanup socket to the exact granted local endpoint/database. A counted rejecting fetch sentinel shows zero outbound HTTP. No Clerk requests, keys or hosts are consulted.

## Deadline and cleanup contract

Proposed finite caps: connect10s, lock3s, statement15s, individual concurrency control30s, overall work180s and one separate shared cleanup20s. Explicit Vitest per-test and lifecycle-hook limits must accommodate these allowances; no default short teardown timeout or fresh overall allowance per test. Poll barriers with bounded short observations; UI/tool waits yield within60s.

Track all owned backend PIDs/backend_start, target/role, run-unique application names, actual queries and owned blockers. Release barriers in finally, cancel/drain only exact owned work and close every client. No role-wide or constant-application cancellation. All setup failures enter bounded cleanup. Before dispatching/awaiting EACH lazy query, cancel, schema drop or close, check remaining absolute allowance; merely constructing a lazy query or racing eagerly started work against a timeout is insufficient. Each operation must fit within the remaining allowance. No new cleanup dispatch after expiry.

Attempt all bounded cleanup and exact environment/global restoration even when another cleanup step fails; preserve the primary failure and report aggregated cleanup uncertainty. Only the fixture's proven owned schema may be removed. Identity mismatch, unexpected sessions/profile, unresolved work or expired cleanup means HOLD with target preserved, not assumed clean completion. Record source/tool/input/target identity and barrier/cleanup receipts for root review.

## Remaining gates

Independent plan review and root ratification precede Luna high implementation in an isolated bounded worktree. Independent exact-source review precedes root's separate native grant and coordinated offline/native execution. No execution is granted by this document.

Controlled Clerk profile/security/signout and new/existing invitation journeys, fragment preservation, trusted verified-email behavior and deployment scheduling remain external gates deferred by the user. This package neither retries those journeys nor claims Identity acceptance. Default capability contracts, financial authority and all existing accepted fixtures remain unchanged.
