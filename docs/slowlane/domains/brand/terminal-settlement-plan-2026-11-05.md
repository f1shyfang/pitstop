# Brand terminal settlement — implementation and delivery plan

Branch: `MichaelF/brand-kit-terminal-settlement-20261105`

Base: main `91d97a85`. PR #64 was merged; delivery is one follow-up PR referencing it.

Status: local implementation and independent source reviews pass; final browser conflict coverage and hosted delivery are current.

## Delivery stages

- [x] Specify original-credit, Pilot capacity, durable evidence and claim-fence contracts; independent Sol medium plan review.
- [x] Luna high: Creative receipts, exact-version S3 storage, provider/runner/materializer integration and atomic negative decisions. Sol medium review findings fixed and re-reviewed.
- [x] Luna high: shared Pilot terminal quota, original-credit settlement and account-before-operation locking. Sol medium review passed.
- [x] Compose same-AppTx quota/credit/visibility settlement, additive 0020 migration and generated metadata; verify real PostgreSQL old-state upgrade, fresh migration and rerun. Sol medium migration/visibility review passed.
- [ ] **Current:** finish the remaining stale-edit website-refresh browser case. Brand CORE, pronunciation and fresh-session persistence, and selective website refresh already passed against real Clerk and an isolated app.
- [ ] Record final evidence, commit reviewed work, push one draft follow-up PR and complete hosted checks.

## Fixed contract / safety invariants
- Reuse original Billing credit operation and original period bucket; never create another ledger. Extend CreativeBillingTerminalEvidence to discriminated captured-output / terminal-no-output / never-dispatched arms. Never-dispatched has genuine internal dispatch-exclusion receipt and no fabricated provider identity; existing nonempty-provider checks must be replaced per arm while retaining all scope/unit bindings.
- One generated object on bounded Pilot path: 10MiB image/persona_base or50MiBvideo. Reject second output/oversize before writes, retain/quarantine uncertainty. Shared1GiB storage.bytes meter; same AppTx credit+capacity settlement/audit/job projection, no external calls under locks.
- Creative persists authenticated provider operation observation, dispatch intent, immutable measured output proof and version-specific deletion intent/receipt. Append-only receipts bind workspace/job/initiator/inputHash/providerclientref/providerid+version/status and source claim fence.
- Increment dedicated monotonic claim fence when claiming/reclaiming job. Verify current random token+expiry+fence for new receipts and effects. Receipt from valid earlier claim can be reloaded/reconciled under fresh claim; never accept stale caller mutation. Receipt identity/hash is stable for exact replay; conflict retains/reconciles holds instead of overwriting evidence.
- Output capture requires exactly one decoder-verified private immutable object matching recorded key/version/SHA/measuredbytes, persisted authenticated successful provider receipt and existing reserved credit/byte bindings. Capture actual bytes and free unused hold; atomically capture original credit operation before making deliverable visible.
- Release of held capacity/credits requires either (a) durable proof no provider dispatch ever started (lock protected dispatch intent absence plus append-only non-dispatch receipt), or (b) authenticated terminal provider observation tied to dispatched operation plus no possible live output writes; any stored/uncertain object must first obtain exact version-specific provider-confirmed deletion receipt. A failed job, empty intents, cleanupState,404/notfound,timeout,canceled request or generic provider string is never sufficient.
- Generation storage must use a separate exact-version deletion/receipt API (never existing upload remove which deletes all versions/key). Persist each unique immutable write attempt BEFORE externalPUT. Object keys include unique write-attempt identity; no reuse after deletion. A write attempt is quiescent only with confirmed definitive PUT result, never timeout/status/listing. CAPTURE ALSO requires every PUT attempt quiescent and exactly one surviving successful version across all attempts. Prohibit replacement PUT while an earlier attempt is unresolved; confirmed surplus successes must be deleted with receipts before capture. Include paused-old-PUT -> freshclaim capture blocked test as well as release blocked. If a paused/unknown earlier PUT may complete, cleanup can delete confirmed objects but settlement must retain holds until every attempt is confirmed quiescent and every successful version is confirmed deleted. Native paused-old-PUT -> newclaimcleanup/release blocked -> oldPUTcompletion test is mandatory. R2 cannot claim version-specific generation deletion unless its immutable unique attempt key has acknowledged PUT and its generation adapter proves exact key binding; unsupported storage remains unavailable.
- Release used storage only from exact confirmed deletion evidence; never refund alreadycaptured credits for ordinary later deletion. Unknown/lostresponse remains reconcilable; lateoutput nevertriggersdoublecapture/release.
- Member scope admits holds. Service creative.jobs.run with durable original-workspace existing-effect authority settles old commitments after member revocation, but never permits new dispatch/reference read after revocation. Use consistent identity/workspace -> Pilotgrant/usage -> Billingaccount/operation -> Creativejob/evidence -> allocations lock order, checking actual existing helper order before coding.
- Coordinator must prelock the real Billing account/operation before resolving Creative evidence; existing settleCreative currently resolves evidence too early and needs explicit account-before-Creative lock integration/refactor. Billing owns terminal evidence port contract; implementation reloads locked Creative facts on same AppTx. No HTTP caller can supply trusted terminal evidence, bytes, object identity or fence.
- Existing legacy ports remain failclosed where terminal composition unavailable. Do not claim unavailable provider or paid live test as acceptance. No production writes/deploy/merge or paid external provider calls without explicit authorization.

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
- Real isolated browser: Brand CORE, pronunciation confirmation/invalidation, fresh sign-in persistence, and selective `example.com` refresh pass. Dedicated pronunciation captures were visually inspected. Clerk fixtures and owned local processes were cleaned up.

## Acceptance boundaries

Development credential search found Clerk configuration only. No Replicate token was configured in the Vercel project; available storage/decoder settings were production-only and were not retrieved. Paid/live provider execution, live media upload/private preview, decoder acceptance and pronunciation audio remain blocked by missing development configuration.

Distinct-member browser revocation cannot be demonstrated through the current pilot invitation UI; backend revoked-member settlement is covered by genuine native Identity checks. A second session is the same user and is reported as such. The local periodic Brand runner is not evidence of deployed scheduling.

Production migration, activation, deployment and merge are outside this execution. The [runtime contract and deployment order](../creative/generated-output-terminal-runtime.md) require paused old workers, matching application deployment and forward repair. No production price is introduced; native pricing is an explicitly synthetic seven-unit baseline.

## Evidence

Local evidence is retained at `/tmp/brand-terminal-verification-20261105/`, including native logs, full/targeted regression logs, final migration/type/lint logs and browser JSON/screenshots. The final PR records portable result summaries and remaining gates.
