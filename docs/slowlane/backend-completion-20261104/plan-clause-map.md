# Approved backend plan-clause map — 2026-11-05

Planning evidence, not a new independent implementation review. All 83 original slices map to existing criterion intents. No new product requirement is proposed. Exact complete slice contracts and their exit checks are retained in the JSON so numeric bounds, security negatives, migration/driver tests, rollout limits and evidence gates cannot disappear behind a summary.

**Concrete gap:** the 134 acceptance summaries omit the specific details below. They are mandatory refinements of already-listed criteria. Attach the original plan references (or these annex references) to the existing rows; do not turn every detail into another PR or claim it is a wholly uncovered feature. Full source implementation and execution remain unverified.

| Slice | Existing criteria | Detail annex |
|---|---|---|
| SLICE-IDENTITY-00 | IDENTITY-12, IDENTITY-13 |  |
| SLICE-IDENTITY-01 | IDENTITY-01, IDENTITY-11, IDENTITY-12 |  |
| SLICE-IDENTITY-02 | IDENTITY-02, IDENTITY-04, IDENTITY-05, IDENTITY-11 |  |
| SLICE-IDENTITY-03 | IDENTITY-03, IDENTITY-04, IDENTITY-05, IDENTITY-06, IDENTITY-11 |  |
| SLICE-IDENTITY-04 | IDENTITY-06, IDENTITY-07, IDENTITY-08, IDENTITY-11 | ID-INVITE-BOUNDS |
| SLICE-IDENTITY-05 | IDENTITY-08, IDENTITY-12 | ID-INVITE-BOUNDS |
| SLICE-IDENTITY-06 | IDENTITY-09, IDENTITY-10, IDENTITY-11 |  |
| SLICE-IDENTITY-07 | IDENTITY-01, IDENTITY-02, IDENTITY-03, IDENTITY-04, IDENTITY-05, IDENTITY-06, IDENTITY-07, IDENTITY-08, IDENTITY-09, IDENTITY-10, IDENTITY-11, IDENTITY-12, IDENTITY-13 | ID-EXECUTED-GATES |
| SLICE-BRAND-00 | BRAND-K11, BRAND-K14 |  |
| SLICE-BRAND-01 | BRAND-K1, BRAND-K2, BRAND-K3, BRAND-K4, BRAND-K11, BRAND-K14 | BRAND-BODY |
| SLICE-BRAND-02 | BRAND-K6, BRAND-K7, BRAND-K8, BRAND-K13, BRAND-K14 |  |
| SLICE-BRAND-03 | BRAND-K8, BRAND-K9, BRAND-K10, BRAND-K14 |  |
| SLICE-BRAND-04 | BRAND-K5, BRAND-K11, BRAND-K12, BRAND-S4-S5 | BRAND-HEALTH |
| SLICE-BRAND-05 | BRAND-K5, BRAND-K12, BRAND-S4-S5 | BRAND-HEALTH |
| SLICE-BRAND-06 | BRAND-K13, BRAND-K15 |  |
| SLICE-BRAND-07 | BRAND-S6A, BRAND-K14 | BRAND-OBS |
| SLICE-BRAND-08 | BRAND-K14, BRAND-K1, BRAND-K2, BRAND-K3, BRAND-K4, BRAND-K5, BRAND-K6, BRAND-K7, BRAND-K8, BRAND-K9, BRAND-K10, BRAND-K11, BRAND-K12, BRAND-K13, BRAND-K15 |  |
| SLICE-INTELLIGENCE-00 | INTELLIGENCE-AC14 |  |
| SLICE-INTELLIGENCE-01 | INTELLIGENCE-AC1, INTELLIGENCE-AC2, INTELLIGENCE-AC3, INTELLIGENCE-AC4, INTELLIGENCE-AC13, INTELLIGENCE-AC14, INTELLIGENCE-AC15 |  |
| SLICE-INTELLIGENCE-02 | INTELLIGENCE-AC1, INTELLIGENCE-AC3, INTELLIGENCE-AC11 |  |
| SLICE-INTELLIGENCE-03 | INTELLIGENCE-AC1, INTELLIGENCE-AC3, INTELLIGENCE-AC5, INTELLIGENCE-AC6, INTELLIGENCE-AC13 |  |
| SLICE-INTELLIGENCE-04 | INTELLIGENCE-AC6, INTELLIGENCE-AC7, INTELLIGENCE-AC11, INTELLIGENCE-AC12, INTELLIGENCE-AC13 | INTELLIGENCE-RETENTION |
| SLICE-INTELLIGENCE-05 | INTELLIGENCE-AC4, INTELLIGENCE-AC5, INTELLIGENCE-AC8, INTELLIGENCE-AC13 |  |
| SLICE-INTELLIGENCE-06 | INTELLIGENCE-AC8, INTELLIGENCE-AC9, INTELLIGENCE-AC10, INTELLIGENCE-AC12, INTELLIGENCE-AC13, INTELLIGENCE-AC14, INTELLIGENCE-AC15 | INTELLIGENCE-ENTRY-BOUNDS |
| SLICE-INTELLIGENCE-07 | INTELLIGENCE-AC1, INTELLIGENCE-AC2, INTELLIGENCE-AC3, INTELLIGENCE-AC4, INTELLIGENCE-AC5, INTELLIGENCE-AC6, INTELLIGENCE-AC7, INTELLIGENCE-AC8, INTELLIGENCE-AC9, INTELLIGENCE-AC10, INTELLIGENCE-AC11, INTELLIGENCE-AC12, INTELLIGENCE-AC13, INTELLIGENCE-AC14, INTELLIGENCE-AC15 | INTELLIGENCE-LOAD |
| SLICE-PLANNING-00 | PLANNING-C09, PLANNING-C10, PLANNING-C12 |  |
| SLICE-PLANNING-01 | PLANNING-C01, PLANNING-C03, PLANNING-C10, PLANNING-C11 | PLANNING-ADMISSION |
| SLICE-PLANNING-02 | PLANNING-C02, PLANNING-C03, PLANNING-C04, PLANNING-C10, PLANNING-C11 |  |
| SLICE-PLANNING-03 | PLANNING-C06, PLANNING-C10, PLANNING-C11 | PLANNING-ADMISSION |
| SLICE-PLANNING-04 | PLANNING-C07, PLANNING-C10, PLANNING-C11, PLANNING-C12 | PLANNING-RUNNER |
| SLICE-PLANNING-05 | PLANNING-C02, PLANNING-C07, PLANNING-C09, PLANNING-C10, PLANNING-C11 |  |
| SLICE-PLANNING-06 | PLANNING-C05, PLANNING-C08, PLANNING-C10, PLANNING-C11 |  |
| SLICE-PLANNING-07 | PLANNING-S7, PLANNING-C01, PLANNING-C02, PLANNING-C03, PLANNING-C04, PLANNING-C05, PLANNING-C06, PLANNING-C07, PLANNING-C08, PLANNING-C09, PLANNING-C10, PLANNING-C11, PLANNING-C12 | PLANNING-OPERATIONS |
| SLICE-CREATIVE-00 | CREATIVE-S0A, CREATIVE-AC12, CREATIVE-AC13 |  |
| SLICE-CREATIVE-01 | CREATIVE-S0A |  |
| SLICE-CREATIVE-02 | CREATIVE-AC01, CREATIVE-AC02, CREATIVE-AC03, CREATIVE-AC04, CREATIVE-AC10, CREATIVE-AC12 |  |
| SLICE-CREATIVE-03 | CREATIVE-AC07, CREATIVE-AC08, CREATIVE-AC12, CREATIVE-AC13, CREATIVE-AC14 | CREATIVE-MEDIA-PROTOCOL |
| SLICE-CREATIVE-04 | CREATIVE-AC08, CREATIVE-AC12, CREATIVE-AC14 | CREATIVE-LIBRARY |
| SLICE-CREATIVE-05 | CREATIVE-AC05, CREATIVE-AC06, CREATIVE-AC13 | CREATIVE-BYTE-APPROVAL |
| SLICE-CREATIVE-06 | CREATIVE-AC06, CREATIVE-AC07, CREATIVE-AC13 | CREATIVE-MEDIA-PROTOCOL |
| SLICE-CREATIVE-07 | CREATIVE-AC02, CREATIVE-AC03, CREATIVE-AC04, CREATIVE-S6 |  |
| SLICE-CREATIVE-08 | CREATIVE-AC04, CREATIVE-AC10 |  |
| SLICE-CREATIVE-09 | CREATIVE-AC09, CREATIVE-AC13 | CREATIVE-TRAINING-VALIDATION |
| SLICE-CREATIVE-10 | CREATIVE-AC10, CREATIVE-AC11, CREATIVE-AC12, CREATIVE-AC13, CREATIVE-AC14 |  |
| SLICE-CREATIVE-11 | CREATIVE-AC01, CREATIVE-AC02, CREATIVE-AC03, CREATIVE-AC04, CREATIVE-AC05, CREATIVE-AC06, CREATIVE-AC07, CREATIVE-AC08, CREATIVE-AC09, CREATIVE-AC10, CREATIVE-AC11, CREATIVE-AC12, CREATIVE-AC13, CREATIVE-AC14, CREATIVE-AC15, CREATIVE-S0A, CREATIVE-S6 | CREATIVE-LOAD-ROLLOUT |
| SLICE-PUBLISHING-00 | PUBLISHING-P1, PUBLISHING-P2, PUBLISHING-P7, PUBLISHING-P8 |  |
| SLICE-PUBLISHING-01 | PUBLISHING-P1, PUBLISHING-P7 |  |
| SLICE-PUBLISHING-02 | PUBLISHING-P2, PUBLISHING-P3, PUBLISHING-P4, PUBLISHING-P7 |  |
| SLICE-PUBLISHING-03 | PUBLISHING-P2, PUBLISHING-P3, PUBLISHING-P4, PUBLISHING-P8 |  |
| SLICE-PUBLISHING-04 | PUBLISHING-P6, PUBLISHING-P7, PUBLISHING-P8 |  |
| SLICE-PUBLISHING-05 | PUBLISHING-P4, PUBLISHING-P5, PUBLISHING-P6, PUBLISHING-P7 | PUBLISHING-EXECUTION-BOUNDS |
| SLICE-PUBLISHING-06 | PUBLISHING-P1, PUBLISHING-P2, PUBLISHING-P3, PUBLISHING-P4, PUBLISHING-P5, PUBLISHING-P6, PUBLISHING-P7, PUBLISHING-P8 | PUBLISHING-RETENTION-ROLLOUT |
| SLICE-ADVERTISING-00 | ADVERTISING-R1, ADVERTISING-R8, ADVERTISING-R10 |  |
| SLICE-ADVERTISING-01 | ADVERTISING-R2, ADVERTISING-R4, ADVERTISING-R6, ADVERTISING-R7, ADVERTISING-R8 |  |
| SLICE-ADVERTISING-02 | ADVERTISING-R2, ADVERTISING-R3, ADVERTISING-R9 |  |
| SLICE-ADVERTISING-03 | ADVERTISING-R1, ADVERTISING-R9 |  |
| SLICE-ADVERTISING-04 | ADVERTISING-R3, ADVERTISING-R4, ADVERTISING-R8, ADVERTISING-R10 |  |
| SLICE-ADVERTISING-05 | ADVERTISING-R6, ADVERTISING-R7, ADVERTISING-R8, ADVERTISING-R9 |  |
| SLICE-ADVERTISING-06 | ADVERTISING-R5, ADVERTISING-R6, ADVERTISING-R7 |  |
| SLICE-ADVERTISING-07 | ADVERTISING-R1, ADVERTISING-R2, ADVERTISING-R3, ADVERTISING-R4, ADVERTISING-R5, ADVERTISING-R6, ADVERTISING-R7, ADVERTISING-R8, ADVERTISING-R9, ADVERTISING-R10 | ADVERTISING-TIMING |
| SLICE-PERFORMANCE-00 | PERFORMANCE-P1, PERFORMANCE-P11, PERFORMANCE-P12, PERFORMANCE-P14 |  |
| SLICE-PERFORMANCE-01 | PERFORMANCE-P1, PERFORMANCE-P2, PERFORMANCE-P3, PERFORMANCE-P10, PERFORMANCE-P13 |  |
| SLICE-PERFORMANCE-02 | PERFORMANCE-P11, PERFORMANCE-P13, PERFORMANCE-P4 |  |
| SLICE-PERFORMANCE-03 | PERFORMANCE-P2, PERFORMANCE-P3, PERFORMANCE-P4, PERFORMANCE-P11 | PERFORMANCE-SYNC-BOUNDS |
| SLICE-PERFORMANCE-04 | PERFORMANCE-P9, PERFORMANCE-P12 | PERFORMANCE-PRIVACY-RESTORE |
| SLICE-PERFORMANCE-05 | PERFORMANCE-P5, PERFORMANCE-P6, PERFORMANCE-P9, PERFORMANCE-P12 |  |
| SLICE-PERFORMANCE-06 | PERFORMANCE-P7, PERFORMANCE-P8, PERFORMANCE-P14 |  |
| SLICE-PERFORMANCE-07 | PERFORMANCE-P1, PERFORMANCE-P2, PERFORMANCE-P3, PERFORMANCE-P4, PERFORMANCE-P5, PERFORMANCE-P6, PERFORMANCE-P7, PERFORMANCE-P8, PERFORMANCE-P9, PERFORMANCE-P10, PERFORMANCE-P11, PERFORMANCE-P12, PERFORMANCE-P13, PERFORMANCE-P14 |  |
| SLICE-BILLING-00 | BILLING-01, BILLING-02, BILLING-03, BILLING-04, BILLING-05, BILLING-06, BILLING-07, BILLING-08, BILLING-09, BILLING-10, BILLING-11, BILLING-12, BILLING-13 |  |
| SLICE-BILLING-01 | BILLING-01, BILLING-02, BILLING-07, BILLING-10, BILLING-12, BILLING-13 |  |
| SLICE-BILLING-02 | BILLING-02, BILLING-03, BILLING-04, BILLING-06, BILLING-10, BILLING-13 |  |
| SLICE-BILLING-03 | BILLING-05, BILLING-08, BILLING-13 |  |
| SLICE-BILLING-04 | BILLING-01, BILLING-06, BILLING-07, BILLING-12, BILLING-13 |  |
| SLICE-BILLING-05 | BILLING-11, BILLING-13 |  |
| SLICE-BILLING-06 | BILLING-09, BILLING-12, BILLING-13 |  |
| SLICE-BILLING-07 | BILLING-03, BILLING-04, BILLING-05, BILLING-06, BILLING-07, BILLING-08, BILLING-09, BILLING-10, BILLING-11, BILLING-12, BILLING-13 |  |
| SLICE-PROVISIONING-00 | PROVISIONING-12, PROVISIONING-14 |  |
| SLICE-PROVISIONING-01 | PROVISIONING-01, PROVISIONING-02, PROVISIONING-05, PROVISIONING-12, PROVISIONING-13 |  |
| SLICE-PROVISIONING-02 | PROVISIONING-03, PROVISIONING-04, PROVISIONING-06, PROVISIONING-09 |  |
| SLICE-PROVISIONING-03 | PROVISIONING-06, PROVISIONING-07, PROVISIONING-08, PROVISIONING-09, PROVISIONING-12 |  |
| SLICE-PROVISIONING-04 | PROVISIONING-06, PROVISIONING-10, PROVISIONING-11 |  |
| SLICE-PROVISIONING-05 | PROVISIONING-11 |  |
| SLICE-PROVISIONING-06 | PROVISIONING-01, PROVISIONING-03, PROVISIONING-05, PROVISIONING-09, PROVISIONING-10, PROVISIONING-11, PROVISIONING-12, PROVISIONING-13, PROVISIONING-14 | PROVISIONING-BACKFILL-FLAGS |

## Mandatory detail annexes absent from acceptance summaries

### ID-INVITE-BOUNDS

Attach to IDENTITY-07, IDENTITY-08.

- `docs/slowlane/feature-planning/identity/implementation-plan.md:67`: Expose owner-only paginated InvitationDto list/details, no extra detail API needed. Enforce member/foreign/preacceptance denials; create explicit member invitations without existence disclosure. Strict keyring/HMAC/hash/link handling; missing signing fails before commit. Create/dedupe/expiry/revoke/resend throttle under workspace lock. 20 new invitations/owner/workspace/hour; resend60s/max5 attempts/rolling24h; pending active attempt prevents duplicate enqueue. Unknown resend warns and confirms duplicate risk. Fresh verified Clerk email plus explicit consent; no direct add. Tighten inactive accepted replay HTTP422/no workspace details, update existing client/tests atomically (current recovery may return membershipActive false). Accepted replay active remains neutral; removal never undone.

- `docs/slowlane/feature-planning/identity/implementation-plan.md:75`: Adopt existing durable attempts/runner rather than process-lifetime delivery. Require genuine exact-purpose service capability, persisted IDs/current owner under supplied AppTx before claim, lease token30s, budget20s/limit25, timeout10s. Separate expired-started recovery scan before disabled queued attempts. Commit before provider call, no network locks; actual Clerk adapter gated by verified configuration. Reconcile outcome with genuine capability and persisted immutable attempt/lease, allow terminal-only settlement after revocation, latest sequence aggregate only. Unknown no blind retry; stale/forged/wrong-purpose results rejected. No membership/expiry/owner change from delivery. Document scheduler unconfigured state, no schedule creation here. Hook slice1 observability adapter into verified outcome/claim/error paths. Service-only bounded aggregate query measures queued count and oldest queued createdAt age (server now minus oldest, zero when empty); no invitation email/token/provider payload or actor labels. Emit expired-started/unknown counts separately, no misleading queued-as-sent metric. Unit/native tests verify queue-age arithmetic/empty queue, attempt sequence/idempotent outcome counter behavior and privacy with injected sink.

- `docs/slowlane/feature-planning/identity/implementation-plan.md:69`: Acceptance: all R7 cases including owner page2/wrong role, known active no-op, wrong/unverified email/new+existing account, exact14day boundary, accept/revoke/expiry/transfer races, same/different actor replay and removal/rejoin. Key rotation/missing config/tampered hash; no token DB/log/audit/owner DTO. Dedicated page clears fragment before invitation auth UI initialization where practical, allows required Clerk scripts only, preserves in-memory consent; rendered sign-in/up/redirect/reopen fallback and outgoing URL/metadata leak checks. No real email sent in ordinary tests. Trace R6–R8,R11; S5/S6.

### ID-EXECUTED-GATES

Attach to IDENTITY-12.

- `docs/slowlane/feature-planning/identity/implementation-plan.md:93`: 3. Meaningful focused suites first, then repo checks once per final source: `pnpm --filter @repo/web typecheck`; `pnpm --filter @repo/web exec vitest run src/modules/identity src/lib/auth/workspace.test.ts src/lib/jobs/service.test.ts src/lib/audit.test.ts src/lib/client/api-fetch.test.tsx --maxWorkers=1 --fileParallelism=false --passWithNoTests=false`; full `pnpm --filter @repo/web exec vitest run --maxWorkers=1 --fileParallelism=false --passWithNoTests=false`; repo lint and build scripts from actual package.json. Do not fabricate unavailable tests on main; adopt reviewed tests with source then run. Native uses explicitly verified TEST_DATABASE_URL_UNPOOLED and actual postgres.js/Drizzle queries, including arrays/Date/JSON and concurrency barriers. Heavy suites serialized; skips/timeouts are not passes. Maintain expected-file manifest and record nonzero file/test counts for every focused gate; passWithNoTests=false is mandatory and skipped native suites remain RELEASE BLOCKED. No production URL/secret output.

- `docs/slowlane/feature-planning/identity/implementation-plan.md:95`: 5. Operational evidence: exercise controlled local/staging bootstrap success/failure, denied auth, CAS conflict and invitation queued/failed/unknown outcomes through the injectable sink; aggregate content-free event counts and queue-age samples into a baseline report at docs/slowlane/feature-planning/identity/implementation-evidence/observability.md in the future implementation branch. Root runtime operator owns staging baseline and alert/sink configuration (no deployment or contact now). Record measured baseline and proposed sustained unknown/queue-age alert thresholds for root review, or telemetry backend/alerting UNCONFIGURED; never claim external monitoring active. Contract tests assert event whitelist, secret/email canary exclusion and sink-failure isolation. These satisfy PRD operational measures/spec S9 rather than substituting audit rows.

### BRAND-BODY

Attach to BRAND-K11.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:40`: Raise streamed Brand JSON limit16→512KiB in `presentation/http.ts` with strict per-field bounds, reject overflow413, retain actual field limits; validate literal nonpublic website hosts at save and full public resolution only at fetch. Reject whitespace-only offers while preserving exact nonblank promotion text. Keep timezone UTC fallback explicit because runtime currently provides no workspace timezone. Preserve10-rule uniqueness/cap and all15 field labels/clear behavior.

### BRAND-HEALTH

Attach to BRAND-S4-S5, BRAND-K12.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:68`: Split always-built DB-only `jobs` from health-aware `refreshAdmission` and executing `refreshRunner` exactly as spec. Job GET/apply/dismiss/replay must work when scheduler/token disabled; only new dispatch/admission requires health. Job DTO supplies createdAt/updatedAt/leaseExpiresAt/attemptCount/serverNow/executionAvailable/delayed; retain jobId in workspace-scoped session state for reload and authorize GET. Read persisted job state when deduplicating/replaying, do not hardcode queued.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:80`: Keep public-metadata-v1 only Name/What you do, at most2 bounded sourced suggestions; no new AI key/provider/PDF/media crawler. Use pinned public connection/TLS/DNS/redirect15s total/identity≤2MiB contract from spec, no unsafe fallback. Validate output before persistence; preserve meaningful no-suggestions and safe failure. Worker service capability validates before health/candidate discovery, persisted initiator rechecked at claim/finish; max one extraction/call,18s budget,60s lease,two attempts, fenced late results, no network inside AppTx.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:82`: Implement specified health start/completion sequence CAS (DB timestamps), configRevision reset, success/failure/crash semantics, default-disabled admission, first authorized empty-queue sweep bootstrap and5minute freshness check. Add nonsecret `BRAND_REFRESH_CONFIG_REVISION`, `BRAND_REFRESH_ENABLED` configuration via assigned env/config owner, plus safe documentation; do not expose/change tokens in logs. Operations owner later configures one-minute authenticated scheduler for existing internal POST. Enqueue health is a snapshot; outage immediately afterward retains queued job and exposes delayed status after120seconds. No token presence presented as liveness evidence. No unauthenticated new heartbeat route.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:84`: Checks: rejected bad token/scope cannot read queue/update heartbeat; missing/future/stale/mismatched heartbeat rejects new enqueue; first empty sweep enables only when flag turned on; sequence CAS ignores older completion; failed/crashed sweep does not refresh successful health; race stop-after-enqueue preserves recoverability; membership loss before/during fetch fences results; expired lease/retry/exhaustion/dismiss late finish cannot resurrect. Safe-fetch test matrix IPv4/IPv6/mapped/private/reserved/rebinding/mixed DNS/redirect downgrade/content type/compression/bytes/time limits and actual sandbox public TLS metadata fetch. Operational scheduler proof includes exact config/version/capability purpose and at least two scheduled successful sweeps; never log token. Exit K5/K12 operational only with real evidence; missing scheduler/egress/setup is a named blocker, not mock pass.

### BRAND-OBS

Attach to BRAND-S6A.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:100`: Event allowlist: requestId, fixed operation/outcome/error enum, durationMs, counts, aggregate revision and opaque/digested command/job correlation only. No values/field text/website/HTML/audio/object keys/signed URLs/tokens/raw errors/actor contact data. Emit request attempts as committed/replayed/validation/conflict/unavailable/failed; count these as request outcomes, not unique saves. Logical `save_committed`, `media_associated`, `suggestions_applied` occur only after successful transaction and only when replayed=false. Use deterministic event identity from scoped command identity plus event type, hash before emitting; operational aggregation deduplicates that event identity for the24h replay window. Rolled-back requests emit no commit/acceptance event. Do not add side effects/network calls inside DB transactions or fail a user save because the telemetry sink is down. Plain structured server logs are the initial emitter; monitoring integration may consume these later. Operational counters are best-effort diagnostics, not billing/audit accounting; lost events during process failure are disclosed, never fabricated from successful HTTP assumptions.

- `docs/slowlane/feature-planning/brand/implementation-plan.md:106`: Operations runbook records example redacted events and queries, metric definitions/limitations, scheduler-health freshness and oldest runnable refresh>5minute alert. In controlled test setup stop sweeps and advance time, verify unavailable admission/delayed UI and alert condition, then restore and verify recovery; alert delivery is marked unconfigured if no monitoring sink exists. Baseline save/conflict/failure/refresh acceptance/correction metrics start from real events only; no invented targets or existing dashboards. Exit PRD measurable-outcome and spec observability obligations, with monitoring-delivery status explicitly recorded.

### CREATIVE-MEDIA-PROTOCOL

Attach to CREATIVE-AC07, CREATIVE-AC13.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:59`: Then deliver current-member upload reserve+intent+operation-ID in one genuine AppTx, after-commit multipart, durable complete intent, exact part lengths/manifests/server complete, decoded context validation and quota commit/ready projection. 8MiB parts and100MiB demo supported without app-host relay. Canonical MediaDto/SetDto; private proxy/range access, no public bucket or browser completion authority. Configure real decoder readiness, bounded sandbox and allowlists; fail closed but permit safe CRUD when generation provider absent. Audio MP3/WAV/M4A/Ogg/WebM only with actual validated codecs; pronunciation has no video; past_ad stays video-only pending owners. Reconcile private bytes/quota terminal states and unused session expiry under live fences; do not overwrite committed quota projection with cleanup state.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:85`: Persist per-stage submit intent/key, claim in workspace-first lock order with exclusive live lease/fence; after-commit network only; max20 tasks and total30s shared budget for all job/media recovery. Deadlines/abort consume remaining budget. Poll known IDs; never retry ambiguous Replicate create. Manual uncertainty port/runbook needs root approval before enablement; absent unique provider evidence holds job/reservations unknown. Narrow revoked-initiator handler only reconciles existing effect/allocations and quarantines output; new reservation/dispatch/attachment denied. Output validates expected kind/count/order/composition, actual bytes/MIME/checksum and permitted destination/egress, writes immutable deterministic intents/keys, commits existing byte slots, then capture/outbox/projection in actual transactions. No random orphan write, raw-request dispatch or “success” before verified settlement. Durable cancel distinguishes pre-submit prevention, uncertain submission and confirmed later provider outcome.

### CREATIVE-LIBRARY

Attach to CREATIVE-AC08.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:69`: Implement ordered image/video sets of ≤100 unique exact ready members, name/rename/reorder/archive with CAS and single consistent set+member read. Curated selection requires licensed configured content. Library search/title/caption/format/execution filters and separate placement summaries, tuple cursor pagination, typed result hydration, real previews/downloads. Archive confirmation explains holds; media archive hides new use and marks deletion eligibility; creative/set archive does not delete independent media; active zero-reference media remains. Hold release and confirmed deletion plus Billing deleted tombstone decrement bytes once; 24h eligibility metric,90d redacted evidence proposal honored only with owner policy.

### CREATIVE-BYTE-APPROVAL

Attach to CREATIVE-AC05, CREATIVE-AC06.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:77`: Resolve and freeze server canonical inputs, exact refs/sets/prefs/models/source/annotations/capabilities in quote; Billing local quote ID distinct from local Creative ID. Approval rechecks versions/expiry/entitlement/membership under agreed workspace→Billing→Creative locks. Atomically reserve credits and per-slot complete worst-case output byte budget, persist actual operation IDs, freeze target variant and audit/job/outbox. Same-key same-body returns same job under quote lock after concurrent consumption; changed body conflicts. Zero-price action records actual Billing evidence; unchanged Custom import persists source/rights audit with no provider/no AI debit. Slideshow action always configured, not inferred free. UI synchronously invalidates quote on every input/dependency/model change and rejects in-flight stale quote response.

### CREATIVE-TRAINING-VALIDATION

Attach to CREATIVE-AC09.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:109`: Persist all existing trait controls and sources, licensed gallery, exact base review and consent. Separate paid base and training quote/approval/byte budgets, never infer training from base. Dataset/weights use distinct server-only records/validator/store, strict configured formats/limits below absolute spec ceilings (1GiB stored/stage,1000 archive entries,2GiB expanded), streaming isolated validation, no pickle/code/traversal/nested bombs. Validate actual dataset images/captions, approved destination/model version and safe weight schema/artifacts/checksums. Use existing holds and deterministic storage/recovery; provider dataset URL ephemeral allowlisted, no prompt/key leakage. Publish trained version only after verified artifacts and settled stage; draft traits/base edits clear eligible review/current training selection while preserving old used versions. Revocation/archive prevents new use, existing effects settle safely; provider retention terms absent → training unavailable.

### CREATIVE-LOAD-ROLLOUT

Attach to CREATIVE-AC15, CREATIVE-AC13.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:134`: Load target: seed10k creatives per workspace and two tenant fixtures, 20 concurrent members for5min reading paged list/detail through actual handlers; measure p95<1s list/detail and accepted status write<2s excluding providers. Control errors/queue-age/held bytes/ready invariant metrics safely; alert15min stalled jobs and24h cleanup eligibility. No invented provider throughput target. Flags per format/model/language, media, training and distribution; disable new dispatch on rollback while reads/terminal settlement/cleanup continue. Shadow checks never send provider requests. No down-migrate live jobs or release unknown holds to make counters look clean.

- `docs/slowlane/feature-planning/creative/implementation-plan.md:134`: Load target: seed10k creatives per workspace and two tenant fixtures, 20 concurrent members for5min reading paged list/detail through actual handlers; measure p95<1s list/detail and accepted status write<2s excluding providers. Control errors/queue-age/held bytes/ready invariant metrics safely; alert15min stalled jobs and24h cleanup eligibility. No invented provider throughput target. Flags per format/model/language, media, training and distribution; disable new dispatch on rollback while reads/terminal settlement/cleanup continue. Shadow checks never send provider requests. No down-migrate live jobs or release unknown holds to make counters look clean.

### INTELLIGENCE-RETENTION

Attach to INTELLIGENCE-AC7, INTELLIGENCE-AC12.

- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:82`: Implement common-fence correction/redaction graph, all-revision payload/URL/identity removal, dependent insight text removal, receipt scrub and source association, input/query scrubbing, job fence/cancel, keyed identity tombstones and content-free outbox. Enforce 365-day maximum content retention/earlier license TTL, terminal query cleanup24h, receipt24h; erasure uses same path. Backups/restore suppression and key-retention design must be root-reviewed before real customer input. Tombstone check under new key/after receipt expiry prevents known provider identity resurrection; unknown new manual content is explicit fresh command per spec.

- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:86`: Acceptance/tests (AC6,7,11–13): redact inspect every revision/insight/job/query/receipt/cache, replay original+different bodies under scrubbed key, provider reingest after24h/new key, late result, key loss fail-closed; opportunities stale/revalidate including audience rename/archive; retention same erasure path; native correction/accept/export/redact races. Consumer duplicate/reordered/failed acknowledgements and missing consumer remain pending; same-transaction copy/redact race ensures no stale use. Simulate backup restore only on isolated DB, replay erasure ledger before reads/dispatch. Actual backup policy remains a root-dependent activation blocker.

### INTELLIGENCE-ENTRY-BOUNDS

Attach to INTELLIGENCE-AC8, INTELLIGENCE-AC9, INTELLIGENCE-AC13, INTELLIGENCE-AC15.

- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:110`: Actual operational-entry validation task: retain a strict POST internal/worker body ≤2KiB with only `maxJobs` integer1–10 default1, `maxOutbox` integer0–25 default10 (a deliberate tightening within spec cap100), and `maxRuntimeMs` integer100–60000 default30000. Unknown fields, actor/workspace/job/source/result/completion overrides, floats/negative/over-cap values and conflicting controls reject before runner work (422; byte overflow413). Identity requireServiceCapability(request,'intelligence.jobs.run') authenticates the route: missing/invalid token→401, wrong/disabled purpose→403, missing shared composition→503. No cookie/session substitutes for service capability. CLI obtains serviceCapabilityForCli for the same purpose and invokes the same bounded runner; absent/invalid token/scope config exits nonzero/unavailable without work. Define CLI `--max-jobs`, `--max-outbox`, `--max-runtime-ms` with identical defaults/caps; retain existing `--limit` as a documented alias for maxJobs and reject simultaneous alias/canonical flags, unknown flags and any actor/workspace/completion argument. No implicit environment-derived tenant override.

- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:112`: Add actual HTTP route/runtime and CLI entry integration tests on the disposable DB with synthetic token/scopes restored in finally; production factory is exercised with injectable test-only transport, not mocked lifecycle authorization. For every missing/invalid/wrong-purpose capability, bad/oversized body/flag and override attempt, assert zero job claims, provider calls, Billing reservations/captures/releases and outbox deliveries, and unchanged DB rows. Valid bounded HTTP and CLI calls must reach the same runIntelligenceWorker service with normalized controls, real purpose capability and persisted tenant/initiator loading; compare counts/state against identical seeded inputs and prove no caller-supplied authority. Test wrong-purpose branded capability/disabled scope using actual Identity assertion and CLI missing-config behavior separately. These operational tests complement per-job current-owner and forged settlement tests; they do not substitute for them.

### INTELLIGENCE-LOAD

Attach to INTELLIGENCE-AC15, INTELLIGENCE-AC13.

- `docs/slowlane/feature-planning/intelligence/implementation-plan.md:128`: Measure PRD performance targets on declared synthetic dataset (50 audiences,100 competitors,10,000 revisions),50 concurrent workspace sessions, p95 list/save<1s, healthy scheduler claim<60s; safe telemetry counters/status/latency only. Verify stalled/unknown/invalidation alerts and no raw excerpts/URLs/credentials. Usability target≥70% of10 opt-in owners remains a future research task, no outreach requested here.

### PLANNING-ADMISSION

Attach to PLANNING-C06, PLANNING-C12, PLANNING-C11.

- `docs/slowlane/feature-planning/planning/implementation-plan.md:53`: Extend application/ports.ts, infrastructure/{identity-runtime,postgres-repository,admission-repository}.ts, domain/contracts.ts and existing Home/Composer/Thread regions. Persist threads/title/link, ordered immutable user text/intents and request atomically; max2 active and atomic fixed-minute limits under current workspace fence. Unsupported Creative intents retain text with explicit unavailable state; attachments remain disabled until genuine completed-media authorization is bound. Home imports Performance-owned HomeSummary; PaceDial must not invent metrics.

- `docs/slowlane/feature-planning/planning/implementation-plan.md:35`: Bind read membership+lookup and mutation workspace fence. Strict16KiB streamed JSON guards, codepoint/UTF-8 validation, exact shared envelope and errors, UUID key+payload hash, full-result receipt replay and success audit once. Tighten owner roles for audience/policy at route and transactional layer. Preserve objective snapshot semantics and partial campaign saves.

### PLANNING-RUNNER

Attach to PLANNING-C12, PLANNING-C07.

- `docs/slowlane/feature-planning/planning/implementation-plan.md:67`: Implement new infrastructure/runner-discovery.ts against rate/cursor schema: short global cursor lock released before tenant locks; per-class budgets and rotating workspace selection; atomic claim CAS/lease60s and heartbeat; backoff capped1hour; after10 reconciliation failures alert and retain work. Per-candidate revoked/poison failures do not abort other work. Integrate existing presentation/internal-run.ts, app/api/planning/internal/run/route.ts and server-only application/runner.ts; add CLI wrapper only if existing runner entrypoint does not expose safe invocation. External scheduler provisioning is a separate operational dependency.

### PLANNING-OPERATIONS

Attach to PLANNING-S7.

- `docs/slowlane/feature-planning/planning/implementation-plan.md:95`: - `application/retention.ts`: export `runPlanningRetention(tx,capability,{now,batchSize})`, max1000 rows/pass, called by existing application/runner.ts under genuine planning.jobs.run. `infrastructure/retention-repository.ts` performs scoped keyset cleanup: terminal prompt/context copies older than30days; normalized outcome evidence older than374days only if Billing confirms obligation resolved; generic replay response payload after24hours but preserve durable aggregate/source acceptance/settlement uniqueness. Never erase unknown operation keys, request/attempt/reservation bindings, live lease evidence or unresolved settlement. Conversations/briefs persist until authorized erasure, not the prompt-copy cutoff. Rate bucket cleanup deletes only window_start<databaseNow−2hours, max1000, without deleting live counters or singleton runner cursor. Application runner treats cleanup as bounded maintenance after fairness dispatch/reconciliation/settlement budgets, so it cannot starve effects.

- `docs/slowlane/feature-planning/planning/implementation-plan.md:97`: - `infrastructure/observability.ts`: export sanitized `recordPlanningMetric(name,value,tags)` and `recordPlanningRunnerHeartbeat(now)` using the program's configured telemetry sink; allowlist tags class/state/safeErrorCode, exclude prompts, IDs with user payload, tokens and raw URLs. Instrument identity-runtime/relay-runtime/runner and claim/settlement adapters for save latency, CAS/replay, queue oldest age/depth, stale lease, unknown and unavailable/denied metrics. `application/health.ts` returns internal-only sanitized heartbeat/queue age; no unauthenticated route or tenant payload exposure. External alert configuration belongs operational owner: unknown settlement>1hour, runner gap>5min, malformed-output and tenant-fence spike thresholds; if monitoring backend absent, health and events can be tested but alert delivery remains blocked rather than simulated.

- `docs/slowlane/feature-planning/planning/implementation-plan.md:98`: - `infrastructure/feature-flags.ts`: export server-only `getPlanningFeatures()` with validated boolean env keys `PLANNING_MANUAL_ENABLED`, `PLANNING_REVIEW_ENABLED`, `PLANNING_DISPATCH_ENABLED`, `PLANNING_CALENDAR_ENABLED`; proposed new flags default false when absent/invalid and log only a safe configuration code. Manual/readiness/calendar HTTP/client capability DTOs expose booleans, never environment values. Evaluate flags at operation entry and current dispatch claim; disabling manual blocks new manual mutations while retaining authorized reads/export and reconciliation; review flag blocks new review/approval, calendar flag yields source unavailable plus undated queue, dispatch flag blocks new reserve/send only. Disabling any flag must not disable terminal settlement/reconciliation for existing effects. Configure flags only in a later authorized operational task; no environment changes here.

### PUBLISHING-EXECUTION-BOUNDS

Attach to PUBLISHING-P5, PUBLISHING-P7.

- `docs/slowlane/feature-planning/publishing/implementation-plan.md:64`: - Claim lease60s/fence+heartbeat20s,≤20batch/≤30s runner, DB clock, auth/dependency checks before durable effect marker and network. Pre-effect safe retry5attempts max, jitter30s/2m/5m/10m inside+15m deadline. After effect marker ambiguous/crash becomes lookup only; resume transfer/submission only with documented same-operation protocol safety or definitive non-acceptance evidence.

- `docs/slowlane/feature-planning/publishing/implementation-plan.md:65`: - Normalized ack/processing/inbox/public/failed/unknown; public requires verified ID/evidence, no queue/upload-as-Posted. Automatic read-only reconciliation≤12checks/24h then unknown needs attention; manual check≤1/hour starts bounded lookup budget. Fresh placement after unknown must explicit duplicate-risk acknowledgement/new identity, preserve original evidence/allowance.

### PUBLISHING-RETENTION-ROLLOUT

Attach to PUBLISHING-P7, PUBLISHING-P8.

- `docs/slowlane/feature-planning/publishing/implementation-plan.md:72`: - Add structured redacted metrics/audit for due latency, unknown age, lease conflicts/attempts/grant failures/public vs inbox and alert thresholds from spec. Durable cleanup for expired reviews/OAuth secrets; retain unknown operations/allowance/media,374day redacted history/replay keys, workspace deletion coordination. Feed resync communicates expired cursor.

- `docs/slowlane/feature-planning/publishing/implementation-plan.md:75`: - Rollout rehearsal only on isolated environment: additive migration then drafts/reads then configured capability flags then bounded runner. Flags default unavailable for each mode, no auto effects from migration. Verify rollback disables new dispatch, keeps reconciliation-only capability, never rewinds effect-marked jobs or drops evidence. Any live pilot requires future explicit authorization and safe provider accounts; this plan does not authorize it.

### ADVERTISING-TIMING

Attach to ADVERTISING-R9, ADVERTISING-R10.

- `docs/slowlane/feature-planning/advertising/implementation-plan.md:16`: |7 Integrated reachable journey/observability|paid-advertising-settings.tsx; assigned settings.tsx ad-account import only; application/audit.ts/performance-lookup.ts/server-composition.ts; app/api/internal/jobs/advertising/run/route.ts|Source/UI integration against root workspace provider; no fake Home metrics; Performance summary via owner contract. Configure bounded worker reconciliation/alerts; preserve plan restrictions.|Reach Settings→draft→review→paused result→activation review→stop/cancel/result with injected adapter. Loading/empty/error/no config/member/owner/switch workspace scenarios, stale60s/poll5→30/ack2s/first30s/alert5m observations. No browser execution claimed until actually run. R1–R10|

### PERFORMANCE-SYNC-BOUNDS

Attach to PERFORMANCE-P4, PERFORMANCE-P13.

- `docs/slowlane/feature-planning/performance/implementation-plan.md:54`: Pin configuration/owner revision at queue; bounded authenticated service claim/lease/fence, per-page prefetch resolve and commit verify under current entitlement/role. Keep provider transport outside locks. Match YouTube Pacific/DST and Meta verified account days; no arbitrary prorating. Normalize metric revisions/authoritative ordering and bigint/currency. Commit pages/checkpoints/staging atomically; publish complete coverage only after verified range completion. Preserve prior evidence freshness on partial/failure; stale correction invalidates learning. Coalesce exact active source/config/range and bound retries5, capped delay1h, expose terminal reason. Unsupported providers/filters stay explicit.

### PERFORMANCE-PRIVACY-RESTORE

Attach to PERFORMANCE-P9, PERFORMANCE-P12.

- `docs/slowlane/feature-planning/performance/implementation-plan.md:62`: Default disabled; owner enable requires verified namespace and new generation. Disable without paid entitlement immediately excludes old-generation linkage, invalidates learning/pending handoffs and queues physical purge; purge status visible, re-enable waits complete. Implement narrowly proved privacy jobs that survive initiator revocation but cannot ingest/dispatch or read/export data. Identity workspace erasure/tombstone is authoritative; restore replay blocks resurrection. Establish all TTL clocks from PRD, bounded cleanup cursors/tombstone expiry and dependent invalidation before deletion. Active source config has no artificial superseded timestamp. No production database or provider erasure executed.

- `docs/slowlane/feature-planning/performance/implementation-plan.md:64`: Checks: owner disable after downgrade, member denial, absent/fake capability, wrong job/workspace/generation/fence, revoke initiator after queue (purge still completes), deleted workspace with/without tombstone, in-flight writer cannot restore old generation, repeated purge/re-enable, all TTL boundaries including metric/decision summaries/raw heads/receipts and history markers. Gate: no hypothetical generic membership bypass; D4 bound and native races proven before linkage enabled.

### PROVISIONING-BACKFILL-FLAGS

Attach to PROVISIONING-14, PROVISIONING-11.

- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:65`: Backfill only from authoritative exact evidence; old coarse confirmed not presumed safe. Bounded idempotent job marks unresolved rows reconciliation/ineligible, regenerates canonical events from current source with preserved old payloads/digests. Verify counts and duplicate-safe repeat. Isolated DB migration from main+admitted canonical migrations and representative recovery data, real generator/catalog parity and new constraint checks. No production migration. Enable read-only mode first; admission/dispatch/handoff flags default off. Disable new work while retaining history/terminal reconciliation/revocation. Application rollback uses flags and forward schema correction, no destructive SQL rollback.

- `docs/slowlane/feature-planning/provisioning/implementation-plan.md:65`: Backfill only from authoritative exact evidence; old coarse confirmed not presumed safe. Bounded idempotent job marks unresolved rows reconciliation/ineligible, regenerates canonical events from current source with preserved old payloads/digests. Verify counts and duplicate-safe repeat. Isolated DB migration from main+admitted canonical migrations and representative recovery data, real generator/catalog parity and new constraint checks. No production migration. Enable read-only mode first; admission/dispatch/handoff flags default off. Disable new work while retaining history/terminal reconciliation/revocation. Application rollback uses flags and forward schema correction, no destructive SQL rollback.

## Disposition

This finite map closes the organizational slice-to-criterion trace. Existing rows cover every slice’s main behavior; there is no evidence from this audit of a wholly omitted product workflow. The explicit annexes close summary precision gaps only when preserved as controlling gates for implementation and verification. Keep all83 full contract sections and original global entry/release controls accessible; the map does not replace technical specifications, approve historical source or count unrun tests as passing.

Do not import original planning-only STOP text as a new execution stop: current program authorization controls. Conversely, planned deployment/live experiments remain future operational activity and are not requested by this map. Proposed/unratified operational policy and optional future research (e.g. Intelligence opt-in-owner usability study) must keep their original qualifier; no outreach, new provider or invented policy is implied.

Unmapped criterion IDs: none.
