# Brand & Product Knowledge — implementation plan

Status: DRAFT pending independent plan review. **Planning only; this assignment stops after plan closure.** This document describes work for a future separately authorized implementation assignment and performs none of it.

Prerequisite gates actually passed: PRD `/root/prd_reviewer` round2, SHA256 `63954aab54f6fe99c0a6f84514f5d3355f844ec7dc5dbcdf735d9c947bd0f723`; specification `/root/spec_reviewer` round3 (full re-review after documentary factory-name correction), SHA256 `9cd74acd1e658ded96ae9639d1d6c1f6e45a376055544d2b20d2aa65d825d814`. See [review records](reviews/) and [source pins](evidence.md). No historical implementation GO expands this assignment.

## Delivery strategy and ownership

Reconcile existing reviewed Brand source `6ef23b1` and current unaccepted recovery candidate before coding. Main `61486fb` is the published UI baseline; default template `eaae7b4` lacks this feature. The planning branch contains documents only and is not an implementation lane. Future implementation should use an explicitly assigned fresh `MichaelF/` branch from the then-current integration source, preserving other work; do not replace the existing Brand lane or blindly merge recovery branches. Re-read AGENTS and installed Next.js guidance before any code, as required by E1.

| Owner | Exact surface and boundaries |
| --- | --- |
| Brand | `apps/web/src/modules/brand/{domain,application,infrastructure,presentation,client}/`; `apps/web/src/app/api/brand/`; internal Brand refresh route. Brand routing/Profile/Rules/Products function regions in `components/fastlane/brand.tsx` only. Prefer extracted Brand components already present. |
| Creative | `components/fastlane/brand.tsx` MediaUpload/MediaUploadContent region, `modules/creative/` media policies/upload/probe/private bytes and library lifecycle. Own general media association UI integration, not Brand Profile/Products. |
| Intelligence | `brand.tsx` Competitors/initialCompetitors and `modules/intelligence/` competitor producer/API. Member reads/owner mutations, not Brand's broader member writes. |
| Identity/root integration | shared auth/db/audit/jobs/client provider, shell selector, `lib/db/schema.ts`, migration prefix/journal/snapshots/config integration. No cross-owner wholesale replacement. |
| Brand Kit #17 | Rich website/PDF onboarding, review/import orchestration and structured visual identity. Ratifies canonical Brand destination seam; none of its PRD/spec/plan is duplicated here. |
| Planning/Creative consumers | Context snapshots and final asset revalidation; owners adapt their consumers. Outbound #23 retains manual fallback, optional Brand enhancement separately gated. |

One implementation writer per source checkout; explicit function/module ownership before any concurrent work. Independent reviewers must differ from the author. Future worker model/routing, if required by then-current user instructions, must be verified at that time, not inferred from old reports. Preserve exact source/dependency/test pins and incomplete-state ledger throughout.

## Ordered vertical slices

Each slice is bounded, independently reviewable, and ends in observable user behavior plus tests. Existing passing behavior is verified/reused, not rebuilt. A dependency hold on optional work does not block manual core planning or authorize a workaround. No slice executes during this assignment.

### S0 — Reconcile source, dependencies and schema

Read current `docs/slowlane/{program,shared-contracts,ui-ownership,handoff}.md`, recovery reports and all current Brand/Creative/Identity/Intelligence handoffs. Record main/default/integration/producer heads and exact source vs documentation pins. Compare existing Brand files to6ef and classify unchanged/reviewed, changed requiring review, and missing; retain existing batching/AppTx adapter. Verify current `BrandIdentityPort`/shared exports, roles and schemas without accessing secrets. Inspect actual general MediaUpload and CompetitorClient seams rather than assuming fixture UI or completed backend.

Prepare `docs/slowlane/domains/brand/` future implementation evidence additions only in an assigned implementation checkout; do not overwrite the historical planning files or this reviewed planning set. Record source and dependency map, K acceptance status and shared ownership confirmations. No current runtime test has been executed by this planning chat.

Scope setup gates by check class: pure domain/client unit and deterministic contract tests proceed without external providers; native SQL/transaction tests require a verified task-owned isolated DB only; real signed-in browser checks require controlled TEST authentication; actual storage/probe/quota/provider acceptance additionally requires its specific verified sandbox resources. Missing provider setup blocks those acceptance checks, never unrelated core/unit/native checks. Production Neon defaults are never used. Inspect canonical `0003_brand.sql`, integrated schema/journal and root's unapplied Billing0012 situation; get next free migration prefix from integration owner for proposed active-job uniqueness/health additions. A number is deliberately not preempted here. Exit: reproducible candidate, exact dependency pins, assigned writers, isolated test setup or explicitly blocked executable checks. Never mark absent setup as a pass.

### S1 — Persistent profile, tone, offer and pronunciation approval

Files: `domain/model.ts`; `application/{brand-service,brand-repository}.ts`; `infrastructure/drizzle-brand-repository.ts`; `presentation/{http,runtime}.ts`; routes `profile/route.ts`, `rules/route.ts`, `rules/[ruleId]/route.ts`, `promotion/route.ts`, `pronunciation/route.ts`; `client/{brand-client,brand-workspace,mutation-request}.tsx|ts` using actual existing extensions. No new auth implementation.

Verify existing profile/rules/promotion/text-pronunciation persistence and empty revision0. Repair only confirmed gaps. Implement shared name-aware invalidation reducer in domain, called from profile patch and accepted extraction; future import adapter must reuse it. Fingerprint includes current saved Name/text/audio version; legacy3-element approvals become unconfirmed without DDL. Changed/cleared Name clears confirmation permanently while retaining references; no-op name need not. Confirm under current revision/asset check; text-only works. Do not add microphone recording.

Raise streamed Brand JSON limit16→512KiB in `presentation/http.ts` with strict per-field bounds, reject overflow413, retain actual field limits; validate literal nonpublic website hosts at save and full public resolution only at fetch. Reject whitespace-only offers while preserving exact nonblank promotion text. Keep timezone UTC fallback explicit because runtime currently provides no workspace timezone. Preserve10-rule uniqueness/cap and all15 field labels/clear behavior.

Use existing request key/revision protocol and workspace generation clearing. UI success only after commit; retain draft on error/conflict, never regress state after old replay. Read effective pronunciation from current context, not legacy raw confirmation string. Replace fixture phonetics/logo assurances and show unnamed/empty truthfully. Core manual edits remain available without generation credits; do not change Relay plan restrictions.

Checks: existing `application/brand-service.test.ts`, `presentation/brand-route.integration.test.ts`, `client/{brand-client,mutation-request}.test.*`; add focused rename reducer/clear/rename-back/extraction-name cases and confirm-vs-rename barrier case in native suite. Verify all15 fields Save/Cancel/clear across reload/two sessions, rule normalization/10 cap, exact offer/expiry/inclusive date/DST/UTC fallback, keyboard/modal focus/status/error draft retention. Unauthorized/foreign workspace and origin checks apply to each route. Exit K1–K4 text/K11/K14 core, with audio still separately gated.

### S2 — Product/service knowledge with atomic photos

Files: `application/brand-service.ts`, `infrastructure/{drizzle-brand-repository,drizzle-brand-media-repository}.ts`, `application/brand-media-service.ts`, `api/brand/[workspaceId]/products/{route.ts,[productId]/route.ts}`, `client/{brand-client,creative-media-upload,media-upload-port}.tsx|ts`; actual helper `creative-media-upload.test.ts` and adapter tests. Reuse current compound product+photo route and deterministic derived photo idempotency key rather than replacing with independently committed calls.

Verify mode/service restoration and inactive data preservation; products named/optional description/display price, cap24 active; archive excludes future views/context. Existing text-only add/remove remains simple; no full product editor. Upload selected photos through actual `createBrandMediaUploadPort` in `client/creative-media-upload.ts` (imported by `brand-workspace.tsx`); only ready references submitted, retain partial ready retry results scoped to workspace/file/generation; pending/failed selections block combined submit until retried/explicitly removed. On one bad photo, product/links/receipts/audit all roll back. Final response revision may advance multiple internal steps; client uses returned final value. Main-image/order control uses existing bounded complete-collection order and full-collection fallback inspection.

Checks: two-session service/mode restore; concurrent24 cap with native lock barriers; photo-less product missing state; repeated create lost-response retry; rollback on foreign/unready/stale/quota-failed file; ordering complete set/duplicates/revocation/51+ cross-product batching; switch/signout during upload/finalize rejects stale result. Use actual Creative ready port on supplied AppTx plus actual sandbox upload/probe/private preview for acceptance. Fixture-only tests leave K8 media acceptance blocked. Exit K6/K7 and product portions K8/K13/K14.

### S3 — General media and competitor surfaces through their owners

Dependencies: reviewed Creative media engine/storage/quota and reviewed Intelligence competitor producer; source audit currently marks broad upstream candidates unaccepted, so no wholesale adoption. Brand can supply stable association endpoints/tests while producer owners handle their regions.

Creative owner modifies only `components/fastlane/brand.tsx` MediaUpload/MediaUploadContent and domain-owned Creative client helpers. Wire upload/probe→Brand `/media` attach, list/private preview→manual usage correction→persisted order/detach. Existing Creative upload/list/hide alone does not satisfy Brand associations. Ensure logo/product_image/general_photo/general_footage/past_ad/demo are honest categories; pronunciation stays dedicated. Product_image correction requires active product. Server policy table in spec drives UI accept/error text. Demo inclusive100MiB/30seconds versus general footage50MiB/600seconds; remove conflicting shared copy and silent10MiB skip. `past_ad` remains video-only; image stays general_photo. No auto-classifier promise or MIME-policy expansion. Brand owner preserves `application/brand-media-service.ts`, `infrastructure/creative-ready-association-adapter.ts` transaction fence, private preview and non-disclosing errors. Detach does not invoke Creative byte deletion/hide.

Intelligence owner preserves existing `CompetitorClient` in `modules/intelligence/presentation/client.tsx`, competitor application/handlers and `/api/intelligence/workspaces/[workspaceId]/competitors[/[competitorId]]` routes. Retain member list/owner create/edit/archive, producer expectedVersion/idempotency/name/website/description/cap rules; correct contradictory “name or site” copy. Brand only maintains routing seam; no duplicate records/API/fixture import. While reviewed producer absent show unavailable, not empty/seeded success.

Checks: Creative-owned meaningful UI tests for all classification/order/detach/invalid-file states, real measured limits/private preview/revocation/quota, shared-byte association removal preservation. Intelligence owner tests member reads/denied mutations, owner CRUD/preserved description/stale version/foreign IDs/no fixtures. Add integration navigation contract tests spanning Brand tabs without editing other owners' code. Exit K9/K10 and general K8; each producer acceptance remains explicitly blocked until its own evidence exists.

### S4 — Durable website job recovery and bounded admission

Files: `infrastructure/refresh-jobs.ts`, `presentation/runtime.ts` interfaces and default composition, routes `refresh/route.ts`, `refresh/[jobId]/route.ts`, `client/brand-client.tsx`. Proposed domain-owned repository additions for singleton health may live in `infrastructure/brand-runner-health.ts` with types in application; these are new names, not existing exports.

Split always-built DB-only `jobs` from health-aware `refreshAdmission` and executing `refreshRunner` exactly as spec. Job GET/apply/dismiss/replay must work when scheduler/token disabled; only new dispatch/admission requires health. Job DTO supplies createdAt/updatedAt/leaseExpiresAt/attemptCount/serverNow/executionAvailable/delayed; retain jobId in workspace-scoped session state for reload and authorize GET. Read persisted job state when deduplicating/replaying, do not hardcode queued.

Admission serializes profile; same URL/base revision attaches to existing queued/running job even with new command key; stale active job409 suggests dismiss. One active job/profile. Proposed forward migration: add singleton health table and active-profile partial uniqueness if absent. Reconcile duplicate active rows before index: retain oldest, dismiss surplus with cleared claim and safe system audit, preserving history; schema coordinator serializes prefix/journal. Fixtures/native tests must cover pre-index duplicates and late completions; no historical0003 rewrite.

Apply only persisted selected IDs (≤2), succeeded current jobRevision/base knowledgeRevision/website. Changed Name uses S1 reducer. Dismiss queued/running/failed/succeeded unless applied/dismissed; invalidates lease/claim; no knowledge change. Every transaction uses shared authorization/receipt/audit. New command after a failed job gets current revision/key and two-attempt budget; no auto client refresh loop.

Checks: enqueue→disable token/scheduler→authorized read, succeeded apply, queued/running dismiss and identical receipt replay; DB outage503 separate from health; same-key/different payload409; distinct-click active dedupe barrier; stale active conflict; no-suggestions succeeded; stale website/profile apply conflict; atomic terminal transition/apply; delayed after reload by server timestamps; foreign job IDs. Exit durable K5/K11/K12 recovery without claiming configured extraction operation.

### S5 — Safe extraction and operational scheduler health

Files: existing `infrastructure/{safe-website-extractor,brand-refresh-runner,refresh-jobs}.ts`, proposed `brand-runner-health.ts`, `presentation/runtime.ts`, `app/api/internal/brand/refresh-jobs/route.ts`, owned schema definitions plus forward SQL assigned in S4. New health unit/native tests, existing extractor/runner tests and native route suite.

Keep public-metadata-v1 only Name/What you do, at most2 bounded sourced suggestions; no new AI key/provider/PDF/media crawler. Use pinned public connection/TLS/DNS/redirect15s total/identity≤2MiB contract from spec, no unsafe fallback. Validate output before persistence; preserve meaningful no-suggestions and safe failure. Worker service capability validates before health/candidate discovery, persisted initiator rechecked at claim/finish; max one extraction/call,18s budget,60s lease,two attempts, fenced late results, no network inside AppTx.

Implement specified health start/completion sequence CAS (DB timestamps), configRevision reset, success/failure/crash semantics, default-disabled admission, first authorized empty-queue sweep bootstrap and5minute freshness check. Add nonsecret `BRAND_REFRESH_CONFIG_REVISION`, `BRAND_REFRESH_ENABLED` configuration via assigned env/config owner, plus safe documentation; do not expose/change tokens in logs. Operations owner later configures one-minute authenticated scheduler for existing internal POST. Enqueue health is a snapshot; outage immediately afterward retains queued job and exposes delayed status after120seconds. No token presence presented as liveness evidence. No unauthenticated new heartbeat route.

Checks: rejected bad token/scope cannot read queue/update heartbeat; missing/future/stale/mismatched heartbeat rejects new enqueue; first empty sweep enables only when flag turned on; sequence CAS ignores older completion; failed/crashed sweep does not refresh successful health; race stop-after-enqueue preserves recoverability; membership loss before/during fetch fences results; expired lease/retry/exhaustion/dismiss late finish cannot resurrect. Safe-fetch test matrix IPv4/IPv6/mapped/private/reserved/rebinding/mixed DNS/redirect downgrade/content type/compression/bytes/time limits and actual sandbox public TLS metadata fetch. Operational scheduler proof includes exact config/version/capability purpose and at least two scheduled successful sweeps; never log token. Exit K5/K12 operational only with real evidence; missing scheduler/egress/setup is a named blocker, not mock pass.

### S6 — Consistent context and cross-workstream contracts

Files: `application/brand-repository.ts` BrandContext, `brand-service.ts` readContext, `api/brand/[workspaceId]/context/route.ts`, `application/brand-media-service.ts` paging/readiness; consumer owners adapt existing entry points in their own modules. No Brand Kit parser or Outbound generation source changes by Brand owner.

Verify schemaVersion1/revision/observedAt/provenance/effective offer/mode/active products/rules/confirmation/mediaAvailable/mediaNextCursor. All approved knowledge same authorized transaction; ready status is temporal. Consumers fetch remaining pages or bounded selected collection and restart409, never assume first24 complete; revalidate Creative asset versions/current policy/access before use. Store exact consumed snapshot/reference revisions with generated outputs via consumer-owned code. Competitor snapshot is separate versioned Intelligence context, no claim of atomic shared revision.

Record Brand Kit destination proposal in a contract request using canonical service commands/AppTx/revision/idempotency/server evidence; actual onboarding import remains disabled until that item's reviewed mapping/atomicity agreement. No client-authored provenance/direct DB writes. Verify manual Brand editing works with Brand Kit absent; Outbound #23 manual fallback is preserved without requiring this optional integration. No duplicate documents for those items.

Checks: mode/archive/expiry excludes new context without mutating prior snapshots; unavailable/revoked assets and stale page cursor; main fallback beyond first50 across products; independent competitor version attribution; consent/explicit selected provenance; contract tests only at owned boundaries. Exit K13/K15 without claiming rich extraction/generation workflows delivered here.

### S6a — Content-free outcomes and operational visibility

Brand owner adds proposed `modules/brand/presentation/telemetry.ts` (strict safe event schema/emitter) and focused `telemetry.test.ts`, wired from existing `presentation/http.ts`, `application/brand-service.ts`, `application/brand-media-service.ts`, `infrastructure/{refresh-jobs,brand-refresh-runner}.ts` and refresh apply route. This is an explicit new module, not an assertion of existing monitoring. Preserve same-transaction audit registration in `presentation/audit.ts`; audit events are not a substitute for these operational signals. Implement hooks within S1/S2/S4/S5 as those behaviors land, then complete end-to-end outcome checks here before S7.

Event allowlist: requestId, fixed operation/outcome/error enum, durationMs, counts, aggregate revision and opaque/digested command/job correlation only. No values/field text/website/HTML/audio/object keys/signed URLs/tokens/raw errors/actor contact data. Emit request attempts as committed/replayed/validation/conflict/unavailable/failed; count these as request outcomes, not unique saves. Logical `save_committed`, `media_associated`, `suggestions_applied` occur only after successful transaction and only when replayed=false. Use deterministic event identity from scoped command identity plus event type, hash before emitting; operational aggregation deduplicates that event identity for the24h replay window. Rolled-back requests emit no commit/acceptance event. Do not add side effects/network calls inside DB transactions or fail a user save because the telemetry sink is down. Plain structured server logs are the initial emitter; monitoring integration may consume these later. Operational counters are best-effort diagnostics, not billing/audit accounting; lost events during process failure are disclosed, never fabricated from successful HTTP assumptions.

Refresh success records bounded offeredSuggestionCount; selected application records acceptedSuggestionCount after commit. Later manual changes to fields previously sourced from extraction record correctionCount only, no old/new values. These are product acceptance/correction signals, not independent proof of content quality. Queue-age/active/delayed totals come from bounded aggregate queries of persisted jobs using server clock, not raw page content or browser timing; record runner sweep outcome/attempt/fenced/unavailable and association failure codes. Keep downstream rewrite feedback conditional on consumer-owned evidence—no generator work or fictional metric feed here.

Tests: strict schema rejects unknown/unsafe keys, redaction fixtures include nested provider errors/URLs/tokens; failures and rollbacks have zero logical commit counts; retry/replay has one logical save/application event across duplicate requests while attempt metrics may increase; event identity is stable and content-free; sink failure preserves command success and does not leak fallback error content. Assert offered/accepted/correction counts on exact fixture transitions and no duplicate receipt replay, queue age by server clock, unavailable association categories. Log transport can be tested deterministically without provider setup; real operational dashboard/alert evidence is a separate configuration check, not implied by unit tests.

Operations runbook records example redacted events and queries, metric definitions/limitations, scheduler-health freshness and oldest runnable refresh>5minute alert. In controlled test setup stop sweeps and advance time, verify unavailable admission/delayed UI and alert condition, then restore and verify recovery; alert delivery is marked unconfigured if no monitoring sink exists. Baseline save/conflict/failure/refresh acceptance/correction metrics start from real events only; no invented targets or existing dashboards. Exit PRD measurable-outcome and spec observability obligations, with monitoring-delivery status explicitly recorded.

### S7 — Integrated acceptance, review and future release decision

Integration owner combines only reviewed deltas and serializes migration metadata. Separate reviewer reads actual final source/dependency commits, fixes verified findings through assigned owner and re-reviews until no unresolved findings. Run affected checks then current combined typecheck/tests/lint/build according to repo scripts and failure scope; record actual exit codes/counts/skip reasons. Avoid new heavy parallel PGlite/native batches under documented resource policy.

Use real TEST auth in a verified isolated environment for all five Brand tabs, persistence/two sessions/two workspaces, revoked membership, user-visible errors/drafts, switch/signout during delayed responses/uploads, and keyboard/dialog focus/status. Current root browser was blocked before Brand journey by workspace account overlap; Identity/root must resolve/reverify that prerequisite, not bypass it or claim existing mock11 cases prove it. Actual storage/probe/quota/private preview and authenticated scheduler remain separate required gates. No production migrations, deployment, publication, outreach, spending or purchase needed for verification.

Prepare final K evidence ledger with exact source/dependency SHAs, commands, fixture-vs-real scope, pass/fail/skip, review IDs/hashes, screenshots/accessibility evidence and unresolved dependencies. A full-domain acceptance claim requires every required K flow, including producer-owned K9/K10, to pass. Otherwise label core-only/partial with owner and unverified checks. Later release/feature toggles/deployment require a separate assignment; this plan does not authorize them. Rollback design preserves data, disables admission/optional integrations, keeps DB-only recovery and version-aware server compatibility; no destructive down migration or reverting to legacy fingerprint semantics.

## Verification commands and acceptance matrix

Commands are **proposed future checks**, not runs in this planning session. Run from reconciled repo root with verified isolated DB variables supplied safely (never print/copy production values). `TEST_DATABASE_URL_UNPOOLED` preferred for native race tests. Record harness and current dependency SHAs; PGlite/native skipped tests do not count as passes. Existing files may need focused additions from above slices; do not fabricate test names/counts.

```sh
pnpm --filter @repo/web exec vitest run src/modules/brand/application/brand-service.test.ts src/modules/brand/application/brand-media-service.test.ts --no-file-parallelism
pnpm --filter @repo/web exec vitest run src/modules/brand/presentation/brand-route.integration.test.ts src/modules/brand/infrastructure/creative-ready-association-adapter.test.ts src/modules/brand/client/creative-media-upload.test.ts --no-file-parallelism
pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/native-postgres-concurrency.test.ts --no-file-parallelism
pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/safe-website-extractor.test.ts src/modules/brand/infrastructure/brand-refresh-runner.test.ts --no-file-parallelism
pnpm --filter @repo/web typecheck
pnpm --filter @repo/web test --maxWorkers=1 --fileParallelism=false
pnpm --filter @repo/web lint
pnpm --filter @repo/web build
```

Actual signed-in/storage UI harness must be pinned/recovered or committed by its owner before relying on it; the historical scratch `qa.mjs` is not assumed available. Add focused browser cases in the existing reviewed `.slowlane/e2e-tools/` harness only through root's assignment; no made-up invocation/pass. Root owns heavy sequential native/full-program verification. Unit fakes cannot waive native or provider gates.

| PRD | Slice | Completion evidence |
| --- | --- | --- |
| K1 | S1/S7 |15 field Save/Cancel/clear, empty/no fixtures, real server/two-session restore. |
| K2 | S1/S7 | normalized duplicate/cap10/order/remove; barrier-controlled race, visible errors. |
| K3 | S1/S6 | exact offer text/inclusive timezone/UTC/expired/clear and immutable prior snapshots. |
| K4 | S1/S2/S7 | text/audio/name-change invalidation incl extraction reducer/rename-back, stale confirm, real audio/revocation. |
| K5 | S4/S5/S7 | saved URL, unavailable/healthy real metadata result/selective apply/no suggestions/reload/retry/stale conflict. |
| K6 | S2/S6 | service/mode reload and retained inactive knowledge, correct context. |
| K7 | S2/S7 | cap24 race/archive/display-price, atomic ready photos/rollback and retained failed upload draft. |
| K8 | S2/S3/S7 | real upload/probe/quota/private preview, current version/tenant fences/main fallback/order/bytes preserved. |
| K9 | S3/S7 | reviewed Intelligence member-read/owner-write CRUD, preserved descriptions/versions/no fixtures. |
| K10 | S3/S7 | all general usages/demo measured limits/manual correction/detach/video-only past_ad and clear errors. |
| K11 | all/S7 | per-route actor/member/nonmember/foreign-object/replay/CSRF/no-store matrix and native transactions. |
| K12 | S4/S5/S6a | active-job dedupe/health/recovery/SSRF/lease/token/scope/initiator revocation/fenced finish tests. |
| K13 | S6/S7 | same knowledge revision, complete/explicit partial media pages, effective context and consumer snapshot contract. |
| K14 | S1–S7 including S6a | late switch/signout, accessible state/focus/keyboard, persistence/two-session integrated actual evidence. |
| K15 | S6 | canonical destination proposal/disabled unratified import/manual Brand independence and Outbound boundary. |

## Dependency and risk ledger

| Dependency/risk | Owner and unblock evidence | Affected acceptance | Present planning disposition |
| --- | --- | --- | --- |
| Current integration/Identity and browser account overlap | Identity/root reviewed current exports + actual signed-in workspace journey | K11/K14, all integrated UI | Reported root gate still open; do not change unrelated shell in Brand slice. |
| Native DB serialization/SQL driver arrays/dates/JSON | Root isolated DB and exact postgres.js/Drizzle barrier tests, no production target | K2/K7/K8/K11/K12 | Historical tests predate binding; current native acceptance required. |
| Creative broad candidate/storage/probe/quota/UI | Creative independently reviewed public policy/ready port and actual sandbox upload/preview checks | K4 audio/K7 photos/K8/K10 | API candidate exists; real acceptance and general association UI open. Video-only past_ad retained. |
| Competitor producer broad draft unaccepted | Intelligence reviewed reference-only source and member/owner CRUD evidence | K9/K13 | Leave unavailable until admitted slice; no duplicate implementation. |
| Scheduler/health/schema migration | Brand+root/operations reviewed forward schema/env/auth health protocol, isolated migration + scheduled sweep evidence | K5/K12 | Concrete design supplied; no environment or scheduler configured by planning. |
| Brand Kit separate chat/source not available | Brand Kit owner ratifies canonical destination mapping/provenance/atomicity under its own reviews | optional integration K15 | Rich import disabled; core manual and metadata-v1 independent. No outreach/contact sent. |
| Context consumer adoption/media availability | Planning/Creative separately reviewed snapshot/paging/current-asset checks | K13 | Define and contract-test at seams; no generation implementation by Brand. |
| Migration collision/recovery drift | Root assigns next free forward prefix, serializes journal/snapshot and verifies duplicates/health bootstrap | K11/K12 | Preserve0003; Billing0012 noted unapplied, no number assumed free. |
| Rollback legacy approval/readiness regressions | Integration owner tests version-aware downgrade/disable path and preserves DB-only recovery | K4/K5/K12 | Disable optional admission/interfaces; no destructive rollback. |

Observability dependency: Brand owns safe events/aggregate checks (S6a); operations owns any monitoring/alert delivery configuration. An absent sink does not block unit/native core tests; alert delivery remains explicitly unconfigured until proven.

The planning review gate can close with these explicitly named future delivery dependencies. It cannot make their runtime acceptance pass. Stop this assignment after independent plan closure and final consistency review; preserve planning artifacts/reviews and report remaining assumptions.
