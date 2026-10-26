# Planning backend implementation plan

Status: PRD, specification, implementation-plan and binding-addendum independent reviews PASS. Root conditional GO is active for authorized private backend and assigned UI work. Luna implementation has launched; unresolved runtime contracts/integration acceptance remain explicitly blocked rather than removed from scope.

Repository: https://github.com/f1shyfang/fastlane-proj. Owned branch: `MichaelF/slowlane-planning`, documentation baseline parent `bc2f4426d7b55172766a30c00f1feadcfa938357`. Working clone: `/workspace/scratch/5a76baa0b50f/fastlane-proj`. Coordinator reports frozen pnpm installation succeeded without package edits; this plan does not claim runtime tests have run. Independently inspected baseline program/domain brief/AGENTS and complete Strategy/Home sources; current binding program amendment `9319c17382e5841f6e9fdd0fed10f8421b20394e` was also inspected separately from the owned branch.

## Provenance and gates

| Artifact/action | Exact assigned model / reasoning | Evidence and next gate |
|---|---|---|
| PRD, technical specification, this plan | GPT-6.1 Sol / medium, author `/root/sol_planner` | Substantive author work from coordinator draft inputs and independent source inspection. |
| PRD independent review | GPT-6.1 Sol / medium, `/root/sol_prd_final_review` | `prd-review.md` PASS; low findings resolved in specification. |
| Specification review and re-review | GPT-6.1 Sol / medium, `/root/sol_spec_review` | `technical-spec-review.md` current follow-up PASS; S1–S5 explicitly resolved. |
| This plan and root addendum independent review | GPT-6.1 Sol / medium, `/root/sol_plan_review` | `implementation-plan-review.md` PASS; documentation review only. |
| Implementation launched after gates | **gpt-6-luna / high**, `/root/luna_implementation` | Root reports exact configured launch; work in progress, no completion claim. |
| Independent code review | **gpt-6.1-sol / medium**, fresh reviewer separate from implementer | Record launch provenance and review verdict; fixes and follow-up review required before completion. |

Routing statements record assigned/required configuration, not independent platform telemetry. No Luna planning authorship is relabeled. Coordinator persists reviewed artifacts only under `docs/slowlane/domains/planning/`; no branch switching or unrelated changes by domain workers. Root already provided conditional GO; no new generic permission round is needed after the conditions pass. A missing required model or contract is reported honestly.

## Stage 1 — establish an executable private boundary

1. Re-read current branch status, AGENTS.md and installed Next.js guides before code. Preserve unrelated changes and environment files. Limit edits to `apps/web/src/modules/planning/`, `apps/web/src/app/api/planning/` and owned docs; reservation0005 preparation follows root migration convention. Root controls shared schema exports/composition/package environment; Planning may prepare its isolated0005 migration/journal for root integration. New binding UI grant below authorizes only assigned function regions.
2. Implement strict local DTO/schema validation, code-point normalization, canonical UTF-8 serialization, limits/cursors, errors and pure transition policies from the reviewed specification. Export required Identity/owner interfaces from the private module as explicit requirements, not duplicated auth implementations. A test harness may inject actors/scopes and owner ports only from test files; production composition never trusts test/header/browser-supplied roles or workspace IDs.
3. Implement services/repositories with an injected authenticated scope and shared transaction interface. Production handlers cannot operate until a real trusted Identity adapter is bound; unresolved foundation returns explicit503 `FOUNDATION_UNAVAILABLE` without touching data. No copied Clerk middleware, second DB singleton, fixture membership or permissive default. Missing owner ports similarly fail closed on their dependent operations while draft/local persistence remains usable once Identity is real.
4. Root verifies isolated cloud PostgreSQL or disposable Neon and passes its server-only configuration without printing secrets. Cloud apt PostgreSQL16 install encountered unsigned transitive packages. Portable PostgreSQL18.4 binary runs, but initdb refuses root; runuser cannot set groups and uid1001 spawn returns EINVAL. Real PostgreSQL execution is blocked by cloud UID restrictions, not PATH absence. Do not bypass signature checks or use production as fallback. If no verified DB exists, complete pure logic and non-DB checks, record integration tests blocked, and resume database stage once root establishes an isolated runtime. Root's Mac database is inaccessible here.

Deliverable: private contracts/services compile with deterministic test dependencies; production unavailable paths cannot mutate or expose data. This is staging, not completion of authenticated API/UI acceptance.

## Stage 2 — schema, transactions and campaign persistence

1. Define every reviewed Planning table, workspace composite FK, bounds/check/index and version field in private schema. Prepare0005 SQL/schema changes for root-serialized integration; do not alter shared migration metadata unassigned. Bind workspace/actor targets only after Identity supplies their actual types and schema. Test-only foundation fixtures must be clearly isolated and never shipped as production identity.
2. Build workspace-filtered repositories and transactional idempotency receipts. Implement objective/angle/campaign CRUD, full draft field persistence, stable IDs, reusable audience-scoped angles, archive, campaign joins and paginated reads. Enforce normalized-name active uniqueness and aggregate validation with actionable errors.
3. Implement review/approve/revise/archive and immutable brief/events. Apply the reviewed campaign-before-sorted-angle lock protocol; keep incomplete archived draft nullability. Revalidation failures never destroy draft work. Account/audience/entitlement ports must distinguish unavailable from absent/invalid.
4. Implement owner audience writes only if Intelligence agrees to caller-owned shared transactions: receipt plus owner command commit together on one connection. Otherwise keep those write endpoints unavailable; never implement remote dual-write or a local replacement audience table.

Verification: real PostgreSQL migrations after foundation on empty and seeded isolated DB; all owned table/reference isolation; transaction rollback/CAS/replay races; full state matrix and immutable snapshots; bounded cursor ordering; five-angle/name/description validation. Explicit S1–S3/S5 cases in the matrix below are mandatory. If shared migration integration is unavailable, private SQL may be reviewed but migration acceptance stays blocked.

## Stage 3 — durable Relay, proposals and provider safety

1. Implement threads/messages/intents/media references, stable sequence allocation, idempotent send and request status. Persist valid full user text independently of provider input; status is not fabricated assistant content. Rename/list/link APIs remain protected. Unsupported Image/Video/Script preserve intent and show creative-handoff unavailable; attachments remain disabled until Creative authorization/upload completion contract exists.
2. Implement the real configurable JSON HTTP Relay gateway transport defined in the specification addendum, plus unavailable behavior when unset, with structured dispatch/outcome evidence. An unavailable-only stub is insufficient. Use deterministic HTTP transport/contract tests and separately test disabled configuration. Keep deterministic adapters under test-only composition. Actual provider/model/env/credentials need root configuration: inspect safe existing names, do not guess an OpenAI or other provider or send credentials into logs. No test adapter is reachable through production configuration or counts as live success.
3. Implement durable request/attempt repository and explicitly invoked worker application entrypoint: bounded claims/concurrency, leases, write-ahead dispatch marker, authorization/entitlement rechecks, context bounds, response validation, completion CAS, timeout/outcome_unknown and cancellation/recovery fencing. If no production runner/wake-up exists, production provider capability remains unavailable; no fire-and-forget Next route. Implement an authenticated internal runner route plus server-only bounded CLI/runner entrypoint; Identity trusted-service context is required, with missing context failing closed. Root owns scheduling/deployment binding. Before billable provider dispatch obtain durable Billing reservation; capture only verified billable delivery, release definite failures and reconcile unknown without blind release/capture.
4. Implement suggestion result acceptance/dedup and bounded draft-only proposals with exactly-once acceptance. Never automatically approve a brief, mutate an existing campaign or call paid/generation/publishing tools. Reconciliation may only safely attach real completed results or establish confirmed no execution; ambiguous requests refuse retry.

Verification: durable send/reload, concurrent sequence allocation, exactly-once proposal/suggestion acceptance; missing provider/runner/entitlement; invalid schema and malicious text; dispatch/cancel/completion/recovery races including S4. Deterministic tests establish safety only. Real provider acceptance stays blocked until configured adapter, approved retention/minimum-context policy and a working runner have actual evidence. Verification must not cause live purchases, publication, ads or paid media generation.

## Stage 4 — authenticated APIs, calendar and actual UI integration

1. Implement the exact owned API routes/bounds/envelopes in the specification, resolving scope and capabilities through finalized Identity adapters. Enforce request-size limits, signed/opaque scoped cursors, read/write/provider rates and transaction-safe active request limits using the shared limiter or explicitly agreed private adapter. If framework/route access awaits foundation, verify handlers through injected trusted test composition and leave production unbound/unavailable rather than invent authentication.
2. Implement the Publishing-only month projection and separate undated review queue. Workspace timezone defines intervals; source availability differs from no items. No campaign pace/created date placement and no Advertising items until a real dated contract exists.
3. Under the now-issued UI grant and explicit Identity client ports (align real imports when published), implement and connect Strategy/Home goal; owner audience controls and stable routes; angles/descriptions; every planner field/step and draft list; explicit brief review/approval/revise/archive; Planning calendar/queue DTOs for Publishing-owned Calendar consumption; new/recent/rename/link threads, ordered messages/status polling and composer keyboard/retry behavior. Clear workspace caches and pending UI operations on switch. Replace only assigned billing-derived fixture displays with the actual billing query. Preserve existing visual design and do not silently import localStorage.
4. Shared UI ownership is now granted for the listed regions: implement those components against explicit authenticated client ports even while live bindings await Identity. Do not defer assigned UI wholesale. Keep only actual missing live-contract/browser acceptance open. Backend-only delivery cannot be labeled domain complete. Report each unsupported visible action explicitly, retaining the entire reviewed PRD scope for later integration.

Verification: two authenticated sessions, two workspaces, real handlers and UI, reload all saved fields, protected thread links, reader/editor/approver/anonymous/revoked scenarios; loading/error/conflict/retry/unavailable states; calendar midnight/month/DST and partial source failure. Root may perform whole-program browser verification where it holds the integrated runtime; record that evidence separately.

## Mandatory review regression matrix

| Review finding / invariant | Required implementation evidence |
|---|---|
| S1 local angle races | Real concurrent transactions, both lock orders: edit/archive versus review AND approval. Assert one valid serialization, complete old/new snapshot and active-reference rejection; immutable brief text is never replaced by current angle text. |
| S2 owner atomicity | Intelligence shared-transaction test commands create/rename/archive; crash/rollback immediately before commit and response loss after commit, concurrent same-key duplicates and different-key CAS. If real owner integration missing, test contract mechanics but mark owner acceptance blocked. |
| S3 archived incomplete draft | PostgreSQL empty draft→archive preserves null/incomplete payload, remains readable/history-safe/read-only; incomplete review/approved still rejected. |
| S4 dispatched ambiguity | Timeout before lease expiry, response loss, crash after dispatch marker before send, crash before remote-ID persistence and expired lease all refuse unsafe retry; completed invalid output retains evidence; cancellation versus normal/reconciled completion cannot resurrect work. |
| S5 UTF-8 aggregate limits | Normalization expansion, multibyte boundaries, exactly-at/over32KiB, maximum selected angles and full accepted Unicode text preserved when provider input is too large. No partial brief/result write. |
| Isolation and replay | Every owned root/child/API/reference cross-workspace negative case, revoked actor, capability denial, stale version, key/hash mismatch and concurrent duplicate creation/acceptance. |
| Honest integrations | Missing Identity/owner/provider/runner states do no unauthorized work; deterministic adapters are test-only; unavailable calendar is not empty, media filename is not upload, planning approval is not activation. |

## Concrete root/owner contract requests and blockers

| Owner | Required agreement before dependent stage is accepted |
|---|---|
| Identity/root | Actual actor/workspace IDs/FKs, server scope/capability resolver and transaction-consistent membership semantics; DB/transaction types; role mapping; error/fetch/cache/timezone/limiter contracts;0005 schema/journal integration convention. Until bound, production endpoints unavailable. |
| Intelligence | Audience read/context/version/archive semantics and same caller-owned transaction for create/rename/archive; agreed lock ordering and owner DTOs. Missing writes remain unavailable. |
| Brand | Authorized versioned bounded context snapshots. Missing context is disclosed and provider readiness policy explicit. |
| Publishing/Advertising | Scoped account list/current usability/version validation and point-in-time semantics. Publishing authoritative month DTO/availability/cursor/deep links; Advertising excluded from calendar until dated contract supplied. |
| Creative | Completed media authorization/upload contract, approved-brief intake and future handoff; no generation effect in current Planning release. Missing uploads/handoff stay visibly unavailable. |
| Billing | Chat/suggestion entitlement allow/deny/unavailable and current display data, no hardcoded credit/plan inference. |
| Root runtime | Verified isolated PostgreSQL, real provider/model/credential configuration if selected, retention policy, durable runner/wake-up and recovery invocation. No production migrations or secret printing. |
| Root integration | Shared frontend/composition/environment/schema ownership assignments and whole-program integration/browser runtime. Full UI acceptance cannot close until assigned/integrated. |

These blockers do not prevent bounded private implementation after plan PASS, but they prevent claiming affected production/integration acceptance. Re-read current contracts at each stage rather than baking speculative shared exports into code.

## Completion and handoff

Coordinator launched exact gpt-6-luna high writer `/root/luna_implementation` after plan/addendum PASS; implementation is in progress. Implementation proceeds serially within this checkout. At a reviewable checkpoint, launch a fresh exact Sol medium code reviewer with PRD/spec/plan, changed files and actual test output. Reviewer examines security/isolation, all S1–S5 protocols, UI gaps and honest provider boundaries; implementation agent fixes findings, reviewer rechecks substantive fixes. Required repository scripts (discovered from current package files) run for typecheck/lint/test/build; report actual results, missing environment and unrelated baseline failures without hiding them. Do not run redundant broad checks after already passing unless changes warrant them.

Deliver committed owned code/docs and root-assigned integration changes with evidence: reviewed model/task provenance, migration/test commands/results, isolated DB identity without secrets, supported UI journeys, live versus deterministic adapter distinction, remaining contract/provider/UI blocks and follow-up ownership. Coordinator handles branch persistence/integration as assigned; never claim completion from CRUD or test doubles alone. Root's conditional GO supplies authorization once gates pass; subsequent work only pauses for concrete unmet dependencies, ownership or safety requirements, with the relevant blocker stated precisely.

## Binding root addendum — UI, recommendation intake and runtime

Independently fetched latest remote `program.md` and `ui-ownership.md` on `MichaelF/slowlane-backend` after root reported contract freeze at `ebe0237`. Re-read both immediately before code in case of newer decisions. This addendum supersedes earlier pending-ownership wording, not the reviewed isolation/concurrency safety protocols.

Assigned UI edits: `strategy.tsx` Strategy/Planner and campaign pages; `app.tsx` Home/Composer/Thread/PaceDial only; `settings.tsx` Agent/PostChoices/PostLabels only. Preserve Slowlane identity shell, sidebar billing indicators and other functions. Calendar function is Publishing-owned: implement Planning calendar/queue DTOs and coordinate its integration, do not edit Calendar. Import Performance's exported `HomeSummary` into Home when available; expose an honest unavailable prop state until then, never build a second metrics summary. Independently inspected Agent/PostChoices/PostLabels source at baseline: persist exactly their existing controls, as specified in the technical addendum, with no automatic publishing effect.

Add to implementation tasks: persistent workspace post preferences and per-place Relay approval policy controls with CAS/idempotency; HomeSummary integration; internal `acceptRecommendation(tx, context, command)` for Performance with same-transaction auth fence, unique workspace/request key, draft creation and stable replay acknowledgment. No distributed delivery protocol. Include transaction rollback/concurrent duplicate and cross-workspace recommendation tests. Agent policy enablement validates real accessible accounts via Publishing; policy does not publish and downstream Publishing enforces it at execution.

Implement real configurable JSON HTTP gateway adapter code and deterministic transport tests, including non2xx, malformed response, timeout and response-loss evidence. Its gateway wire is an explicit integration contract, not an invented claim of a live vendor protocol. No named AI vendor/key is selected; a vendor-specific adapter requires its real protocol/credential workflow when chosen. Missing endpoint/credentials yields unavailable and blocks live verification only, not implementation of the configurable adapter. Billing reservation/settlement protocol aligns with the frozen root default and remains a required live port.

Root permits isolated migration0005/journal preparation and will integrate shared metadata. Current cloud PostgreSQL UID restrictions block real PG test execution; deterministic repository tests do not replace SQL/locking acceptance. Preserve SQL/transaction tests for root's isolated integration DB and disclose pending results. Do not bypass UID/signature restrictions or access production. No extra product functionality beyond the supplied brief, inspected controls and these binding root contracts is required.

### Database evidence update

Stop further native PostgreSQL installation/UID workarounds under root instruction. Use PGlite/embedded PostgreSQL where supported for local constraint/schema checks, plus unit/repository/HTTP transport tests; identify any unsupported extension/locking semantics. Supply actual postgres.js/Drizzle migration, multi-connection race and isolation integration tests gated by `TEST_DATABASE_URL` (and `TEST_DATABASE_URL_UNPOOLED` only when needed). Test bootstrap must validate isolated opt-in configuration and never fall back to production DATABASE_URL. Root has verified a native PostgreSQL18 baseline and will run these suites against its isolated integration database. Report PGlite evidence, deterministic tests and pending/passed native integration evidence separately; embedded checks do not establish multi-connection lease/locking correctness.


## Current stage and foundation alignment

Plan/addendum gate PASS is recorded in `implementation-plan-review.md` by independent `/root/sol_plan_review` (gpt-6.1-sol medium); implementation worker `/root/luna_implementation` is launched as gpt-6-luna high. Private schema/logic/repositories/transport/tests and assigned UI are authorized and in progress. Fresh independent gpt-6.1-sol medium code review is still required after the implementation checkpoint; it has not been represented as complete here.

Align Stage1 adapters and handlers to the exact target export mapping appended to `technical-spec.md`: shared `@/lib/db` AppDb/AppTx; `requireActor`/`requireWorkspace`/`withWorkspaceMutation`; identityRoute/guardMutation/readJson; shared API contracts; useWorkspace/useWorkspaceApi generation fence; jobs service capability purpose `planning.jobs.run`. Workspace lock precedes domain locks. Target exports were supplied by root in shared-contracts.md, not runtime verified; verify actual Identity implementation and approved role/read-fence semantics before live binding. Do not duplicate auth or broaden access while aligning. No production migration/provider integration acceptance is implied by this documentation update.

Database task remains PGlite supported checks plus gated postgres.js/Drizzle integration suites for root's isolated native PostgreSQL18; no more cloud native installation/UID workarounds. Earlier setup-wait wording is historical and superseded. Calendar remains Publishing-owned under the explicit UI allocation.


## Implementation launch provenance update

Root launched a second exact **gpt-6-luna / high** worker, `/root/luna_worker_storage`, in the separate detached checkout `/workspace/scratch/5a76baa0b50f/planning-worker-check`. Its bounded slice is durable worker SQL, reconciliation/settlement storage and associated tests. `/root/luna_implementation` remains the sole implementation writer in the original checkout for transitions/APIs/assigned UI and will integrate the storage slice. Root explicitly authorizes autonomous Luna subagents with separate ownership/checkouts; retain one writer per checkout, avoid nested coordination waits and overlapping code edits. This records configured launch provenance, not independent model telemetry.

Fresh independent **gpt-6.1-sol / medium** reviewer `/root/sol_code_review` has recorded draft findings C1–C5 in `code-review.md`. These are active review findings, not final acceptance. Final full code review, fixes, follow-up verification and outstanding native/integration evidence remain pending; no completed implementation claim is made.


## Frozen integration correction — 25 October 2026 UTC

Identity shared contract `2fe6c95` freezes cookie-authenticated JSON transport at **16 KiB (16384 UTF-8 bytes)**, superseding the earlier draft 64 KiB request-body limit. Server ingestion must cap the actual streamed body at 16 KiB independently of Content-Length, reject unknown fields and use shared success/failure envelopes. Client serialization must preflight UTF-8 bytes, show an actionable size error and retain unsent text. The individual 16000-code-point message limit remains, but the aggregate 16 KiB serialized body, including JSON overhead and other fields, may reject a message below that character limit; do not silently truncate it.

Planning owns newly declared server-only configuration `PLANNING_RELAY_GATEWAY_URL`, `PLANNING_RELAY_GATEWAY_TOKEN` and `PLANNING_RELAY_GATEWAY_MODEL`. These names are introduced by this domain, not claimed existing environment variables. Missing required configuration yields explicit unavailable behavior; tokens never enter client bundles or logs. Billing live exports are absent: retain the required typed reservation/settlement port and fail billable dispatch unavailable until its actual implementation is bound; do not fabricate a working Billing adapter.

Root verification evidence at remote `70be09e9`: nonnative suite: 18 files PASS; native PostgreSQL18.6 schema suite: 1 PASS; native concurrency setup has 1 FAILURE, `first.begin is not a function`, with a fix pending. This is not a native concurrency pass or complete database acceptance. Keep schema, nonnative and pending native concurrency evidence separate and rerun the affected native suite after the fix.


## Root-verified integration evidence update

At exact remote `18d26e2`, root executed two native PostgreSQL 18.6 tests: **2 PASSED**. Actual concurrent repository fresh/replay calls returned identical full-object acknowledgments with one durable row; schema tenant-FK and version checks passed. This supersedes the earlier native concurrency setup failure (`first.begin is not a function`). It does not establish native worker correctness, full API acceptance, the Performance adapter or final code-review acceptance; those remain open.

Canonical required Identity target: `requireWorkspaceInTransaction(tx: AppTx, actor: Actor, id: string, required: 'member' | 'owner' = 'member'): Promise<WorkspaceContext>`. It forwards the private membership check with `lock: true` on the supplied transaction and starts no new transaction. This is a root-requested target, not yet a published/runtime-verified export; do not claim the transaction guard is implemented or bound.

Current dependency evidence supplied by root: Intelligence `4154` supports audience list/replace using the same caller AppTx; Publishing `46ed` supports AppTx account access; Performance `a811` exports HomeSummary. Align adapters to these concrete contracts after verifying exports; audience list/replace availability alone does not prove every reviewed create/rename/archive facade is integrated. Billing `7eee` capabilities contain no `planning.*`; Planning entitlement/reservation integration remains unresolved and must not be treated as allowed by default.
