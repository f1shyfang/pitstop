# Independent Intelligence code review

Verdict: **REQUEST CHANGES**. This is an independent final implementation review of a fixed checkpoint, not approval of the draft foundation or live research activation. The finite findings below require dispositions and fresh closure against the resulting exact commit.

## Provenance and reviewed inputs

Reviewer: `/root/sol_final_code_review`, independent of the sole implementation writer `/root/luna_implementer`. Requested and accepted route: `gpt-6.1-sol`, medium reasoning. Backend model/settings are not independently introspectable; no assertion of verified runtime identity is made.

Reviewed local commit **7ca4a757c6fe6fc409f1fb1744353c0f160192fe**, including feature commit `780eb71`, against base `bc2f4426d7b55172766a30c00f1feadcfa938357`. Coordinator supplied remote checkpoint `d0d54f95176fed866ff009334e5cb359ea08807c`; this report reviews the local hash, not an assumed equivalence to remote. Identity dependency is the separate temporary integration checkout, coordinator-reported checkpoint `c5ebf85`; Identity exports are not copied into the owned branch and remain under independent foundation review.

Design SHA-256 hashes read at this checkpoint:

- PRD: `218e6db2e0674e565665e3b4cb108b3d791c94450980672ad1fe7ae9d48b37fe`
- Technical specification: `5342c5f2a8098c6153408829da738def02f06d0cbafb1d86da198855934fb545`
- Implementation plan: `caed32167006a8bc073e9827260eb770cddd5421ff0e15df29f44007374f976c`

Scope inspected: schema/0004 payload, repository and receipts, handlers and real Identity composition, all bound route wiring, worker/service/CLI, Billing/Planning ports, provider transports, assigned Brand Competitors and Extras Radar changes, exported audience component and tests. Shared UI diff stays inside the assigned Competitors/Radar regions plus required imports; no Strategy/global-client modification is claimed.

## Findings

### INT-CODE-01 — P1 — Revalidate targets and configuration at result commit

Locations: `infrastructure/drizzle-repository.ts:134,929` and `infrastructure/worker-runtime.ts:343` (paths relative to `apps/web/src/modules/intelligence`). `patchCompetitor` bumps the target version without cancelling pending jobs. `finishResearchJob` checks token/lease/state/generation only; competitor edits do not change generation. A job claimed for competitor version 1 can therefore commit and capture after an owner changes it to version 2. Configuration revision is persisted as literal `1` by `presentation/handlers.ts:446` and never compared at claim/commit, so configuration changes are not fenced either. This violates INT-11 and the approved commit fence.

Fix: under the same workspace transaction re-read persisted typed job inputs, compare every active target/source version and actual server configuration fingerprint before claim and before inserting any batch/evidence. Changed inputs/configuration must terminate safely with no batch and zero capture. Cancel affected pending jobs on competitor edits as specified. Test edit after claim, archive after claim, configuration change before claim/commit, and late completion with an explicit capture-count assertion.

### INT-CODE-02 — P1 — Semantic deduplication commits an orphan Billing reservation

Locations: `presentation/handlers.ts:424-436`, `infrastructure/drizzle-repository.ts:713`. Research acceptance reserves for a fresh job ID before asking the repository whether an equivalent active job exists. With a new idempotency key but the same active scope, `queueResearchJob` returns the existing job; the transaction still commits the new reservation, which is neither linked to a job nor released/reconciled.

Fix: reconcile/resolve semantic active deduplication inside the workspace fence before reserve. Reserve only for the job that will actually be queued, or atomically release a provably undispatched discarded reservation through the approved Billing port. Test two different keys for the same active scope: one durable job, one reservation, no orphan, same returned ID. Include stale-input replacement and expired-active-job behavior.

### INT-CODE-03 — P2 — Expired receipt keys cannot execute again

Locations: `infrastructure/drizzle-repository.ts:1208,1232`. `findReceipt` excludes expired rows, but `saveReceipt` always inserts the same primary key without deleting/replacing the expired row. Retrying after the documented 24-hour retention executes the command and then hits a duplicate key, rolling the entire command back instead of allowing reuse.

Fix: under the existing fence replace only an expired receipt and its source associations atomically, preserving all live committed/scrubbed keys. Test committed and scrubbed expiry, rollback, and reuse with a new body; do not weaken live scrubbed-key rejection.

### INT-CODE-04 — P2 — Research receipts never acquire result source associations

Locations: `presentation/handlers.ts:406-473`, `infrastructure/drizzle-repository.ts:929-1103,1247`. Research acceptance saves an ID-only receipt, but result commit never links it to the evidence returned by its batch. A later source redaction consequently leaves that live research receipt committed instead of scrubbed, contrary to the explicitly reviewed receipt_sources lifecycle. Safe ID-only metadata limits immediate content exposure but does not satisfy the fail-closed redacted receipt contract.

Fix: persist the association from job to all scoped acceptance receipts and add receipt_sources for every returned/reused evidence row transactionally with completion. Redaction must scrub every live associated key. Test both newly inserted and reused observations, multiple semantic-dedup acceptance keys, and retry of original/different bodies after redaction.

### INT-CODE-05 — P2 — Radar does not distinguish superseded evidence and archived targets

Location: `infrastructure/drizzle-repository.ts:1119` (observation SELECT near line 1162). The query labels stale only from competitor version/archive state; it never compares the membership revision against evidence.current_revision. When a later overlapping-scope batch advances an evidence head, the older captured revision can appear current. Archived competitor rows also remain in the current feed whenever another active competitor exists.

Fix: keep immutable historical memberships, expose captured revision and superseded state, and exclude archived targets from the current feed (or provide a separately explicit historical representation). Test overlapping target scopes, later same-ID changed content, and archiving one target while another stays active.

### INT-CODE-06 — P1 — Connected Radar retains redacted excerpts indefinitely

Location: `presentation/client.tsx:494-626`. Radar loads once on mount/workspace change and immediately after its own enqueue; it has no generation check or recurring refresh. Another client's redaction leaves the old excerpt in an active connected view indefinitely. The same omission means queued/running states never advance without navigation, and competitor edits in the shared drawer do not invalidate the Radar count.

Fix: implement bounded active-page generation checking (at most 30 seconds per spec), clear/refetch content on invalidation, and poll active job states with the documented minimum 3-second interval/backoff and cleanup on terminal/navigation/workspace change. Coordinate competitor mutation invalidation with Radar. Test redaction from another client clears a displayed excerpt within the interval, queued-to-terminal progression, drawer mutation count refresh, and switch/unmount suppression.

## Verification and limits

Independent command in `/workspace/scratch/cf376961d333/identity-integration`:

`pnpm --filter @repo/web exec vitest run src/modules/intelligence/application/idempotency.test.ts src/modules/intelligence/application/research-worker.test.ts src/modules/intelligence/infrastructure/providers/providers.test.ts src/modules/intelligence/presentation/client.integration.test.tsx`

Passed **14 tests in 4 files**. These tests do not cover or disprove the concrete missing paths above. Repository/route SQL tests were inspected; coordinator reports supplemental single-session PGlite 18.6 results. No native PostgreSQL setup was retried. This reviewer does not count native concurrent locking, migration recovery, real Clerk/session flows, Identity foundation fixture/recovery, production build, live provider requests, or Billing/Planning production integration as independently passed.

Positive observations: production routes use actual Identity imports and caller transactions; mutation protection and private/no-store envelopes are wired; actor/workspace context is not accepted from browser authority; fixed-origin provider transports deny redirects and bound bytes/time; paid dispatch fails closed because real Billing binding is absent; analysis is explicitly unavailable; provider timestamps remain unknown instead of fabricated; metadata-only receipts now reject nested arbitrary content; schema/SQL include provider identity uniqueness and tenant relationships; capture is after actual staged repository commit in the same transaction and skips a no-op completion.

Root-owned blockers remain valid blockers: native multi-session tests, migration journal/snapshot registration, reviewed Identity foundation/shell wiring, actual quote/usage Billing contract, Planning consumer implementation/acceptance, provider credentials and supported Meta version/rights/countries, synthesis provider, and scheduler. Do not invent ports/prices, substitute configuration flags for real bindings, or require unrelated Performance consent.

Coordinator reports an additional CLI packaging fix is in progress: direct `server-only` dependency and `node --conditions=react-server --import tsx` execution. This delta and the final evidence document have not yet been reviewed. The checkpoint evidence document is stale and still calls several now-present implementations unfinished; it must be refreshed truthfully before closure.

Required closure: writer dispositions by these stable IDs; exact final commit/change list; targeted regression results; independent reinspection of all affected deltas and final evidence. No implementation code was modified by this reviewer.

## Supplemental declared-port check during writer fixes

### INT-CODE-07 — P2 — Billing `billable` decision is discarded

Confirmed independently in the in-progress working tree whose HEAD remains `7ca4a757c6fe6fc409f1fb1744353c0f160192fe`; this is not a claim to review the writer's whole uncommitted delta. Relevant content hashes: `application/research.ts` SHA-256 `54b47c204305ae4af909205cd657c86181ccbfc1394387b904bbb77b2e454f72`; `application/research-worker.ts` `ee0ed2a17dc98ece86bde71dda8d5839121e9f6ab2a82b114c2d06029dfdd4d0`; `infrastructure/worker-runtime.ts` `3a2309b9e671c21490c7a3d39c71daed43910b7bb29bfeb3e01ab1c524d3bfbb`; `presentation/handlers.ts` `2a6747a23df73473cf050604485d482fc955142467323c9f8bd883a7ce163d4f`.

`IntelligenceBillingPort.reserve` explicitly returns `{reservationId,billable:boolean}` (`application/research.ts:35`), but acceptance persists only the reservation ID (`presentation/handlers.ts:472`), the durable job has no billable decision, and claim returns only that ID. `worker-runtime.ts:326` requires a verified usage reference for every result, then `application/research-worker.ts:55-76` unconditionally captures every committed job. A legitimate producer response of `billable:false` therefore cannot take a nonbillable path: absent usage fails the job after provider dispatch, while supplied usage invokes capture despite the producer's decision. This is a real declared-port mismatch even though the absent live Billing binding currently prevents activation.

Fix: settle the exact producer contract before binding. Either durably carry the trusted nonbillable decision through claim/commit and define an explicit producer-approved settlement path that requires no paid usage/capture, or remove the unsupported boolean from the adapter contract and reject/normalize unsupported producer outcomes before enqueue with no dispatch. Never infer a free price from Meta, absent usage, environment flags, or a guessed catalog. Retain actual Billing authorization for nonbillable dispatch too. Add tests for producer-returned billable true and false, restart/claim propagation, zero capture on the approved nonbillable path (or fail-closed pre-enqueue rejection), and missing verified usage for billable work. This finding does not request a guessed free Meta tier or waive the existing quote/catalog/usage producer blockers.

## Independent closure attempt — a6499ac

**Verdict: REQUEST CHANGES remains.** Reviewed fixed local commit `a6499ac7cf17550d8ff19f1d033015e3dd21ab6d`, full diff from `7ca4a757c6fe6fc409f1fb1744353c0f160192fe`, and writer `code-dispositions.md`/updated evidence. Coordinator reports remote `e6331c1fa1f068570c90ef7f550b6efd2d49607b`. Same independently requested/accepted `gpt-6.1-sol`, medium continuation; actual backend identity remains non-introspectable.

| Finding | Closure assessment |
| --- | --- |
| INT-CODE-01 | Closed for inspected production path: competitor mutation cancels jobs, claim and completion compare real config fingerprint, completion re-reads active target versions under the fence before inserting a batch; no-op completion skips capture. Target/config regression assertions passed in independent PGlite run. |
| INT-CODE-02 | Reservation ordering fixed; **open for explicitly requested expired-active-job behavior**, detailed below. |
| INT-CODE-03 | Closed: expired receipt replacement and old association removal occur in the same transaction. Live keys still replay/conflict before save. Expired committed/scrubbed reuse regressions passed. |
| INT-CODE-04 | Closed: result commit associates inserted/reused evidence with all matching scoped acceptance receipts; receipt checks now precede new-work target validation. Redaction/retry regressions passed. |
| INT-CODE-05 | Closed: captured revision and head revision participate in stale status; archived targets are excluded; immutable memberships remain. Regressions passed. |
| INT-CODE-06 | **Open**: timers/mutation events added, but freshness/auth failure and overlapping same-workspace refresh races still retain or restore content. |
| INT-CODE-07 | Closed at adapter normalization boundary: trusted nonbillable outcome rejects before enqueue in the caller transaction. This does not approve a real Billing producer adapter or any price. |

### Remaining INT-CODE-02 behavior

`reusableActiveResearchJob` and `activeResearchJob` do not check queued age or running lease; research acceptance never reconciles expiration before semantic deduplication. A new key for an expired same-scope queued/running job returns that expired record rather than terminalizing it and allowing a fresh job. A scheduled worker may reconcile, but this acceptance path itself does not meet the specified before-dedup reconciliation rule.

Minimal closure: reconcile the matching expired record under the same workspace fence before deciding it is reusable. Regression: expired queued and expired running records each become terminal and a new explicit same-scope command produces one fresh job with exactly one new reservation. Do not dispatch the expired job.

### Remaining INT-CODE-06 behavior

At `presentation/client.tsx:548-556`, refresh errors set only an error message; snapshot/IDs/executable readiness stay populated. A membership-revoked user can receive repeated explicit 403 responses yet retain previously displayed excerpts indefinitely. This is a connected authorization-failure case, not the documented inability to recall already viewed memory from a disconnected browser.

The new 3-second, 30-second and mutation-event refreshes can also overlap. Their responses have no monotonic refresh sequence or Intelligence generation acceptance guard. Identity's shared helper rejects old actor/workspace epochs, but does not reject older responses inside the same workspace. A delayed pre-redaction response can therefore overwrite a newer already-redacted response.

Minimal closure: clear displayed sensitive snapshot/IDs and disable activation on failed authorization/freshness, and reject stale refresh success/error/finally callbacks using a request sequence and/or domain generation guard. Preserve workspace/unmount suppression. Add regressions for explicit 401/403 after an initial excerpt, failed freshness after redaction, and two same-workspace refreshes resolving in reverse order. No broad browser-memory erasure promise is requested.

### Independent verification at this closure

- Fresh in-memory PGlite 18.6 server on port 55438, existing `run-intelligence-db-current.sh`: **17 tests passed / 5 files** (database/idempotency/provider/worker/client). Supplemental single-session evidence only; native multi-session gates remain open.
- Fresh in-memory PGlite server on port 55435, existing `run-intelligence-bound-route-overlay.sh`: **1 test failed / 1 file**. First real competitor POST returned 500 rather than expected 201 at `bound-routes.integration.test.ts:134`. The harness applies Identity/Intelligence migrations and sets HMAC and APP_ORIGIN. No unproven cause is assigned; coordinator/writer notified for diagnosis. Therefore this reviewer cannot independently endorse the reported bound-route pass at this checkpoint.
- CLI package delta inspected: direct `server-only:0.0.1` dependency and matching lock entry, actual script `node --conditions=react-server --import tsx src/modules/intelligence/cli.ts`. This addresses the earlier module-resolution/React condition defect. Coordinator/writer report a real no-work package-script invocation; this reviewer has not independently repeated that CLI invocation.
- Updated evidence accurately preserves native/live/Billing/Planning/build limitations; no full production build pass is claimed. Root-owned live producer bindings and final Identity foundation remain unapproved by this domain review.

No implementation source was edited by this reviewer. Two existing findings remain open, plus the observed bound-route regression needs explanation/fix before closure. All later changes require exact snapshot review and affected regression results.

## Final independent source closure — 3219782

**Source verdict: APPROVE WITH VERIFICATION BLOCKED. All INT-CODE-01 through INT-CODE-07 are closed in inspected code. Full domain acceptance, integration verification and production readiness are not approved.** This section supersedes the earlier checkpoint source verdicts; their test observations remain historical evidence, not rewritten passes.

Exact reviewed local source commit: **`32197829e1eb4b5e7857f28355f27f9cf1926453`**, including `d8dace418f8fc848214b0de7d554c9f8efd46bab`. Reviewed incremental changes from `a6499ac7cf17550d8ff19f1d033015e3dd21ab6d`, writer dispositions and final evidence. Coordinator supplied remote `04c8db7f09d8a590d14e3bbec358d55d7609ebca` for d8dace4; the subsequent remote audit-fix pin was not independently retrieved. Requested/accepted reviewer continuation remains `gpt-6.1-sol`, medium; actual runtime identity is not introspectable.

Final inspected content SHA-256:

- Canonical `apps/web/drizzle/0004_intelligence.sql`: `8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b`
- `infrastructure/drizzle-repository.ts`: `0ff1ce6731dae604766fcff5db055a93adcdd262869d990d488236a41e04a57e`
- `presentation/client.tsx`: `9c861da93893f4f3ec60ff6e3c8e45cf121e4a39305604c27aba37637760681b`
- `infrastructure/runtime.ts`: `da0585b5ac347072e0758839e9b6b4011494eaedb2d2a6f11e219ff8bde379cb`

Remaining finding closure:

- **INT-CODE-02 closed in source.** `activeResearchJob` takes the domain fence, tests queued deadline/running lease and terminalizes an expired matching record before returning reusable work. Database regressions exercise expired queued and running records, distinct fresh IDs, expected terminal reasons and exactly one new reservation each.
- **INT-CODE-06 closed in source.** A monotonically increasing refresh sequence rejects old success/error/finally completions in the same workspace; a lower returned domain generation clears the view. Failed current freshness checks clear the snapshot, target IDs and executable readiness, including explicit authorization failures. Existing workspace epoch suppression remains. Regressions display an excerpt then revoke access, and resolve older pre-redaction data after a newer redacted response; neither path retains/restores the excerpt. Timers and mutation-event listeners retain cleanup. This is an active connected-view guarantee, not forced erasure of disconnected browser memory.
- **INT-CODE-01/03/04/05/07 remain closed**, with their previous scope/production-binding limitations. No new concrete source defect was found in the final reviewed delta.

The canonical migration move is byte-identical to the formerly reviewed domain payload. The old runtime migration file is deleted and both domain and bound-route tests now read `apps/web/drizzle/0004_intelligence.sql`. This is a single payload authority; root still owns journal/snapshot registration and native application/recovery verification.

The audit delta removes the global registration boolean and invokes Identity's idempotent registry at each Intelligence runtime module initialization. Actual Identity `lib/audit.ts:125-139` keeps module-local rules and allows identical re-registration, so the change matches the real dependency contract. The added regression forces the legacy global flag and resets modules, then verifies registration and append. This fixes a demonstrated source mismatch; it is **not proof of the earlier bound-route 500's cause or resolution**.

### Evidence boundary and pending root commands

No PGlite/native/build or other test was launched during this source-only final closure, following root resource scheduling instructions. Writer reports 16/16 cheap unit/client tests, standalone TypeScript, scoped Biome and one audit-reset regression passed. Writer's focused 19/19 PGlite result predates the final null-snapshot guard and canonical path move; it is not relabelled as a final-snapshot run. Independent historical results remain 17/17 domain tests passed and a separate first bound POST returned 500. The failure body was not captured by that earlier assertion; the current test includes a response diagnostic for root's rerun.

For exact reproduction, the earlier independent failing invocation was:

`node /workspace/scratch/cf376961d333/pgtest/node_modules/@electric-sql/pglite-socket/dist/scripts/server.js --port 55435 --run /workspace/scratch/cf376961d333/run-intelligence-bound-route-overlay.sh`

It used the default fresh `memory://` database and the temporary Identity overlay. The script set `TEST_DATABASE_URL` and `DATABASE_URL` to the same loopback disposable target, `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`, `APP_ORIGIN=https://local.test`; the test supplied test-only HMAC/service configuration. That server reported shutdown and stopped after the failure. The independent domain server on port 55438 was explicitly stopped after its successful test run; no reviewer test server was left running.

Root must serialize the following on the exact final source plus reviewed Identity integration, using an explicitly verified disposable native PostgreSQL database; do not substitute a normal application DATABASE_URL or a production target:

1. Set explicit `TEST_DATABASE_URL`, `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`, and for bound runtime only set `DATABASE_URL` to that **same disposable target** and `APP_ORIGIN=https://local.test`. Run from `apps/web`: `pnpm exec vitest run src/modules/intelligence/infrastructure/bound-routes.integration.test.ts` against a fresh empty isolated DB. Diagnose the first-POST 500 using the new assertion; no bound CRUD pass is claimed until it passes.
2. Run `pnpm exec vitest run src/modules/intelligence/infrastructure/database.integration.test.ts` with the same explicit test confirmation contract (the suite creates/drops its random schema), then perform root-owned native independent-session race and canonical migration/recovery checks. Single-session PGlite cannot close these gates.
3. In the integrated, reviewed foundation run the affected tests, route type generation/TypeScript and root-scheduled production build. The previous resource exit 137 is not a passing build.

Actual Billing quote/catalog, trusted usage/settlement binding, Planning same-transaction consumer receipt/generation semantics, live providers/configuration/credentials, scheduler, root migration metadata and real authenticated browser acceptance remain separately blocked. Ordinary CRUD is wired to the real factory, but its final runtime verification remains blocked by the observed bound-route failure. This source approval waives none of those gates. No implementation code was edited by the reviewer.

Final pin clarification from coordinator: source closure above is exactly local `32197829e1eb4b5e7857f28355f27f9cf1926453`, published as remote `089092772ec8228ff3976797fb5d10d0ed59c05c`. `git show` of that exact local commit confirms only the audit registration/runtime regression and evidence/disposition delta atop canonical-migration/freshness/expiry commit d8dace4. Any subsequently edited working files are outside this approval.

Root's newly published Billing facade `71ec368...` and Luna's forthcoming real Billing binding are **outside the reviewed baseline** and require a fresh independent review of their exact implementation, runtime semantics and tests. Baseline code findings are closed; the earlier bound POST 500, native/migration/build gates and all actual producer/consumer integration verification remain explicitly blocked. No future Billing binding is approved by implication.

## Attributed root native verification — 04c8db7 scope

Coordinator relayed a new root-native report: exact remote domain checkpoint **`04c8db7f09d8a590d14e3bbec358d55d7609ebca`**, actual Identity checkpoint **`a6cec99`**, canonical `apps/web/drizzle/0004_intelligence.sql`, PostgreSQL **18.6**, fresh task database **`slowlane_test_intelligence_04c8db7`**. Root reports `database.integration.test.ts` and `bound-routes.integration.test.ts` both passed: **2 files / 2 tests**, including the first bound competitor POST returning **201**, actual membership transactions, replay/body conflict, member mutation denial, audit and worker checks. Root cleaned owned fixture rows and random schema; migration tables remain in that disposable database.

This is **attributed root evidence**, not a test run independently performed by this reviewer. No tests were launched for this update. The earlier bound first-POST 500 was **not reproduced**, so that runtime concern is closed **only at the reported 04c8db7 + Identity a6cec99 native scope**. No cause is inferred and the later audit-registration fix is not credited as its proven resolution.

The independently reviewed baseline source closure remains local `32197829e1eb4b5e7857f28355f27f9cf1926453` / remote `089092772ec8228ff3976797fb5d10d0ed59c05c`; all INT-CODE-01 through INT-CODE-07 are source-closed. This report does not extend the native result to later Billing or Planning bindings, the 321 audit delta's runtime execution, full independent-session concurrency, migration recovery, production build, real browser or live provider acceptance. Those remaining integration/release gates retain their documented status. The forthcoming real Billing binding still requires a fresh exact-snapshot independent review. Same requested/accepted Sol medium reviewer continuation applies; actual backend identity remains non-introspectable.
