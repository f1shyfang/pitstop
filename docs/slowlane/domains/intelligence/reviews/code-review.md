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
