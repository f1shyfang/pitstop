# Brand terminal settlement — implementation and delivery plan

Branch: `MichaelF/brand-kit-terminal-settlement-20261105`

Base: main `2bc2c0b6`, reconciled cleanly after PR #94. PR #64 was merged; this work is delivered in [draft PR #95](https://github.com/f1shyfang/fastlane-proj/pull/95).

Status: reviewed implementation and local verification are delivered in draft PR #95. Its [Checks tab](https://github.com/f1shyfang/fastlane-proj/pull/95/checks) is the authoritative hosted status for the current head.

## Delivery stages

- [x] Specify original-credit, Pilot capacity, durable evidence and claim-fence contracts; independent Sol medium plan review.
- [x] Luna high: Creative receipts, exact-version S3 storage, provider/runner/materializer integration and atomic negative decisions. Sol medium review findings fixed and re-reviewed.
- [x] Luna high: shared Pilot terminal quota, original-credit settlement and account-before-operation locking. Sol medium review passed.
- [x] Compose same-AppTx quota/credit/visibility settlement, additive 0020 migration and generated metadata; verify real PostgreSQL old-state upgrade, fresh migration and rerun. Sol medium migration/visibility review passed.
- [x] Real Clerk browser CORE, pronunciation and fresh-session persistence, stale-review safety, normal refresh cooldown and successful selective retry; independent Sol medium browser review passed.
- [x] Publish the reviewed implementation, final harness and delivery record in draft PR #95. Require successful current-head hosted checks before merge; their live results are linked above.

## Fixed contract and safety invariants

- Reuse the original Billing credit operation and period/lot. No second credit ledger or production price is introduced.
- Reserve one generated object on the shared 1 GiB Pilot meter: 10 MiB for image/persona base, 50 MiB for video. The default production capability exposes only the bounded pinned image path.
- Persist dispatch, authenticated provider observations, unique write intent, confirmed immutable object identity and exact deletion evidence. Receipts bind workspace, original actor, job, input hash, provider client reference, model version and claim fence; caller JSON cannot assert authority.
- Increment the monotonic fence on every claim. New receipts/effects require the current random token, exact fence and unexpired database-clock lease. Valid historical evidence can replay under a fresh authorized claim.
- Capture measured bytes, original credits and readable media/variant state on one AppTx. All PUTs must be quiescent; the exact immutable object must match its manifest, capture effect and confirmed PUT receipt. Ambiguous or conflicting writes retain their commitments.
- Release requires dispatch exclusion or authenticated terminal no-output evidence, with every write quiescent and every confirmed unwanted version deleted. Successful zero-output observations are valid; positive unusable output requires a bound rejection decision or confirmed deletion. Failed status, empty intents, timeout or storage 404 alone never releases commitments.
- Record definitive negative decisions, failed job/variant state and follow-up outbox work atomically. Reuse durable exact-delete confirmations before another external DELETE. Ordinary deletion of used storage retains captured credits.
- Current member scope admits holds, new dispatch and private reference reads. Genuine `creative.jobs.run` existing-effect authority can settle original commitments after revocation. Lock Identity/workspace, Pilot grant/usage, Billing account/operation, Creative job/evidence, then allocations; perform external calls outside those locks.
- Missing adapters or proof fail closed. Unsupported generated R2 writes, video and broader media/model envelopes remain unavailable. Production activation and live acceptance are separate from controlled tests.

## Reviewed implementation

Approval reserves one generated object on the shared Pilot meter and the original commercial credit operation. Capture persists the inspected manifest while capacity is held, then settles bytes, credits and readable media/variant state together. Deferred guards bind ready objects to the immutable capture effect and exact PUT receipt, including asset, key, version, checksum and measured bytes.

`never_dispatched`, authenticated terminal provider observations and explicit output rejection decisions commit together with failed job/variant state and release/cleanup outbox work. A reclaimed worker finishes these original decisions without another provider request. Successful zero-output observations remain valid no-output evidence without requiring a separate rejection receipt. Positive but unusable output requires bound rejection or confirmed deletion.

Cleanup reloads an existing exact deletion confirmation and its intent before issuing another DELETE. A crash after confirmation cannot introduce a different request ID into the immutable receipt. Unknown PUTs still block both capture and release, including after a claim changes. Used-output deletion releases storage while retaining captured credits.

Source review covered correctness/state, security/commercial integrity, architecture/rollout, migration metadata, browser evidence and changed comments. Confirmed findings were repaired and reviewed again. No unresolved source finding remains at this checkpoint.

## Verification completed locally

- Node 24.22.2, pnpm 12.14.0; repository TypeScript and Biome checks pass.
- Focused Billing/Brand and Creative/canonical regression runs establish 770 passing cases after targeted fixture/expectation corrections. Optional native suites skipped by default are not counted as passes.
- Actual PostgreSQL 18: 13 terminal pipeline/replay cases, four capacity/old-state upgrade cases, two credit-lock contention cases and seven legacy generation/SQL bridge cases pass. The terminal pipeline uses controlled Replicate HTTP, real S3 SDK serialization with a controlled transport, and a controlled probe; it does not establish live provider/storage/decoder acceptance.
- Canonical Drizzle runner applied all 15 migrations to a fresh owned database and safely reran after final SQL recomposition. A real pre-0020 generated hold and active lease survive upgrade; fencing initializes at zero, increments on reclaim and rejects the old token. A preexisting upload and capacity contention assertions remain intact.
- Metadata was freshly generated against unchanged main snapshot 0013. Only the receipt table and four expected existing tables change. All 24 new/changed constraint names exist in native PostgreSQL; inherited main constraint-name drift is outside this delta.
- Real isolated browser: Brand CORE, pronunciation confirmation/invalidation, fresh sign-in persistence, and selective `example.com` refresh pass. The stale review was discarded after the second-session edit; no stale Apply request was made, and the old job remained unapplied. Actual admission returned 429, then a UI retry enqueued 202 and applied 200 while preserving the concurrent manual value and pronunciation. Dedicated captures were visually inspected. Clerk fixtures and owned local processes were cleaned up.
- After reconciling main PR #94, its existing-ready-media native journey and media chooser client suite pass 31/31 on the final integration. The one new native case used a separate disposable PostgreSQL 17 database; the other 26 native cases used PostgreSQL 18.

## Acceptance boundaries

Development credential search found Clerk configuration only. No Replicate token was configured in the Vercel project; available storage/decoder settings were production-only and were not retrieved. Paid/live provider execution, live media upload/private preview, decoder acceptance and pronunciation audio remain blocked by missing development configuration.

Distinct-member browser revocation cannot be demonstrated through the current pilot invitation UI; backend revoked-member settlement is covered by genuine native Identity checks. A second session is the same user and is reported as such. The local periodic Brand runner is not evidence of deployed scheduling.

Production migration, activation, deployment and merge are outside this execution. The [runtime contract and deployment order](../creative/generated-output-terminal-runtime.md) require paused old workers, matching application deployment and forward repair. No production price is introduced; native pricing is an explicitly synthetic seven-unit baseline.

## Evidence

Local evidence is retained at `/tmp/brand-terminal-verification-20261105/`, including native logs, full/targeted regression logs, final migration/type/lint logs and browser JSON/screenshots. The final PR records portable result summaries and remaining gates.


## Final browser evidence note

The final run is `browser-complete3` under the retained evidence directory. It reports three passing journey groups and empty browser errors. A descriptive `mutationPath` string initially claimed a stale Apply attempt; the raw record was preserved and an explicit narrative-correction sidecar records the observed `review-discarded` outcome. Source wording is now conditional. HTTP 409 and disabled-Apply branches were not exercised in this run and are not claimed as browser passes.


## Hosted verification record

The initial reviewed backend head `c5276a4c` passed [repository quality, full tests and production build](https://github.com/f1shyfang/fastlane-proj/actions/runs/41869061198), [PostgreSQL 16 Brand native acceptance](https://github.com/f1shyfang/fastlane-proj/actions/runs/41869063928), and [dataset worker image](https://github.com/f1shyfang/fastlane-proj/actions/runs/41869060970). The current-head checks rerun after final publication; inspect the PR Checks tab rather than treating an earlier green head as current acceptance. The PR remains a draft with the explicit live-provider and invitation gates above.
