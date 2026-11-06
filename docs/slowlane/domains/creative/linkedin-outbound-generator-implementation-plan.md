# LinkedIn Outbound Generator — implementation plan

Date: 26 October 2026, Australia/Sydney. Status: execution-ready sequence subject to the dependency gates below; implementation has not started in this task.

Authority: [PRD](linkedin-outbound-generator-prd.md), [technical specification](linkedin-outbound-generator-tech-spec.md), [shared contracts](../../shared-contracts.md), and [UI ownership](../../ui-ownership.md). The PRD also lives in [GitHub issue #23](https://github.com/f1shyfang/fastlane-proj/issues/23). Neither this plan nor a completed prototype establishes release acceptance.

## Execution rules

- Preserve unrelated checkout changes and domain work. Any new branch uses `MichaelF/`. Do not automatically cherry-pick historical integration branches or replace existing shared implementations.
- Before coding, read applicable AGENTS and the installed Next.js documentation. Use the repository's installed tools and lockfile.
- Keep implementation in Creative's outbound submodule, targeting `apps/web/src/modules/creative/outbound/{domain,application,infrastructure,presentation,client}`. These are proposed paths; reconcile them with the actual integrated Creative structure before creating files.
- Integrate through the real shared actor/workspace/AppTx/audit/client contracts. Do not build duplicate identity, workspace, or credit authorities. Brand is not an MVP dependency.
- Use isolated development/test databases and providers. Never substitute a production database when a test environment is missing.
- Stages are ordered, reviewable change sets. Each records source revision, commands, results, skipped checks, and outstanding dependencies. Implementers own their assigned seams; shared migration and composition edits are serialized by the integration owner. This plan assigns responsibilities and does not dispatch agents.
- Write focused tests for business invariants, public behavior, concurrency, and failure recovery. Do not spend effort mirroring private helper structure. A mocked provider pass is not a real-provider pass.

## Dependency and stage map

| Stage | Deliverable | Prerequisites | Primary responsibility |
| --- | --- | --- | --- |
| 0 | Verified contracts, isolated environment, frozen evaluation fixtures | PRD/spec available | Integration owner with Identity/Billing/Creative owners |
| 1 | Pure domain policies and typed ports | Stage 0 source inventory | Creative outbound |
| 2 | Tenant-safe schema and repositories | Stage 1; integrated Identity keys/AppTx | Creative with migration owner |
| 3 | Authorized persistence APIs and request contracts; deterministic workflow boundaries | Stage 2; shared HTTP/auth/audit runtime | Creative outbound |
| 4 | Durable generation/validation execution with deterministic adapters | Stage 3; trusted service runtime | Creative outbound |
| 5 | Real billing bindings and restricted reconciliation | Stage 4; Identity/Billing extension | Billing/Identity with Creative integration |
| 6 | Configured model generation and semantic review | Adapter development: Stage 4 and provider configuration; integrated exit: Stage 5 complete | Creative provider adapter |
| 7 | Integrated Studio workflow | Stage 3 for saved editing; Stages 4–6 for complete journey | Creative UI |
| 8 | Combined acceptance and controlled rollout | Stages 0–7 complete, including Stage 7 browser exit tests | Integration/release owner |

Pure policy work may proceed while shared bindings are unavailable. Persistence/API work waits for actual Identity integration. Provider and Billing adapters can be developed against agreed ports, but paid generation remains disabled until both are integrated and verified. Provider-adapter development and isolated provider verification may begin after Stage 4 with configured access, independently of Stage 5. Stage 6 cannot exit until Stage 5 has passed and the real Billing composition is used. UI work may begin after Stage 3 using development-only deterministic composition. Stage 7 is complete when its integrated browser exit tests pass against the completed Stage 4–6 bindings; it does not depend on Stage 8. Overall feature acceptance and release readiness are established only by Stage 8.

## Stage 0 — Establish the integration baseline

### 0.1 Record actual dependencies and ownership

Inventory the checked-out source and migration journal. Record the integration commit, actual Creative module layout, Identity helpers, schema aggregator, worker/service interfaces, API envelopes, workspace client, and Billing exports. Compare with the spec's observed baseline; documentation about historical branches is not proof of adopted runtime code.

Create an outbound verification record alongside these documents. For each dependency, record available export/source revision, owner responsibility, and missing contract. Confirm Studio routing is the assigned UI seam and reserve the next free migration identifier. Do not copy a historical domain migration number.

**Exit:** a concrete availability ledger, not assumptions about imports. Missing bindings block their dependent stages only.

### 0.2 Close shared design contracts

Agree the real generation quote/reserve/settle/release/reverse adapter and whether settlement uses AppTx or a durable outbox. Define its request IDs, unknown-state queries, amount/policy binding, compensation semantics, and integration tests.

Identity/Billing must supply the spec's restricted membership-independent reconciliation authority. Record its exact purpose, credential validation, allowed existing-obligation operations, workspace lock/audit behavior, and denied content/model/new-reservation operations. Ordinary content service calls retain membership checks. Do not implement a local blanket bypass if the extension is missing.

Select a provider/model and reviewer based on configured access, structured output, evidence/reconciliation, deadlines, retention, and cancellation limits. Follow the applicable provider setup instructions when implementing; never put credentials in source or the verification record. Set explicit generation pricing/quota policy; an absent policy fails closed.

**Exit:** concrete port-to-runtime binding decisions. Provider choice may remain pending for Stages 1–4; real generation remains blocked until resolved.

### 0.3 Prepare evidence before tuning

Configure an isolated native PostgreSQL environment and two users/two workspaces, including two prospects in the same workspace. Establish controllable clocks, scripted provider responses, and crash/restart hooks for job tests.

Freeze the PRD's 30 context fixtures and 40 edited-message fixtures, with source facts, forbidden inferences, expected conflicts/resolutions, scoring rubric, and fixture version. Do this before prompt/model tuning. Prepare evaluation output storage that excludes production data.

**Exit:** reproducible environment instructions and frozen fixture inventory. No model-quality pass is claimed yet.

## Stage 1 — Implement pure domain behavior and ports

### 1.1 Define typed contracts and invariants

Implement IDs, modes/slots, facts/classifications, immutable context/text revisions, findings, warnings, eligibility, job states, obligation dispositions, and strict schemas. Separate provider output DTOs from persisted and client DTOs.

Implement LF normalization and Unicode-code-point counts; 200/800 acceptance caps; whitespace-only/placeholder rejection; required-context and spec input budgets. Save over-limit drafts within the storage budget without truncation. Define canonical validation and generation fingerprints, including preceding-message revisions and context-adoption epoch.

### 1.2 Implement state and dependency policies

Implement explicit conflict resolution, manual context confirmation, snapshot adoption, candidate selection, and downstream acceptance invalidation. Define eligibility from exact current revisions and active validator version; no persisted success boolean may bypass these checks.

Encode the spec's generation outcome matrix as a pure decision policy. Distinguish unrelated acceptance/history updates from target-text, preceding-message, context, generator-version, deletion, and access changes. Include settlement/publication decisions without performing external effects.

Define repository/clock/provider/reviewer/Billing ports and typed failure outcomes. Preserve separation between blocking review verdicts and infrastructure failures.

**Exit tests:** both mode shapes; normalization boundaries including emoji/combining marks/line endings; snapshot/conflict transitions; exact downstream invalidation; warning acknowledgements; fingerprint stability; context epoch switching away/back; every stale-generation disposition and charge decision.

## Stage 2 — Add durable workspace-scoped persistence

### 2.1 Generate and integrate schema

Implement the spec's brief/prospect revisions, contexts/conflicts, draft/candidate/text revisions, acceptances, jobs/attempts, validations, and usage events. Add durable idempotency receipts, generation dependency captures, private staging payloads, and content-free billing obligations/commands needed by the agreed adapter.

Use composite workspace parent keys. Add the stronger `(workspace_id, prospect_id, context_id)` draft/context and `(workspace_id, prospect_id, prospect_revision_id)` context/revision constraints. Prevent a selected revision from referencing another draft/slot. Persist mode and prospect identity immutably.

Coordinate one canonical additive migration and journal/snapshot changes with the migration owner. Test against a database containing the previously applied integrated migrations.

### 2.2 Implement repositories and cleanup boundaries

Use supplied AppTx, optimistic versions, canonical-body-digest receipts, unique validation identities, and stable billing command keys. Keep model response staging invisible to normal reads/history/export.

Implement prospect/draft deletion boundaries, content purge, and retained content-free reconciliation records. Preserve independently saved reusable brief facts. Fence late worker results and clear text-bearing receipts/staging alongside domain histories.

**Exit tests:** migrate a populated isolated base; native FK/unique constraints; same-workspace cross-prospect rejection; two-workspace isolation; concurrent revision/receipt creation; rollback; deletion without orphaned content; obligations survive deletion without retaining message/prompt bodies.

## Stage 3 — Implement authorized application services and APIs

### 3.1 Persist briefs, prospects, reviewed contexts, and drafts

Implement create/list/read/revise operations, context capture/review requests/resolution/confirmation, draft creation/context adoption, message edits/selection/history, and deletion. Follow the spec endpoint prefix and shared envelopes. Check current membership in resource reads and under the workspace lock for mutations.

Define complete request/response schemas from the spec before client integration, including how an unfinished context and its review job can be resumed after reload. Return IDs/versions needed for subsequent requests; do not depend on browser-only state to recover saved work.

A mismatched prospect/context fails before creating jobs or reserving credits. Brief/prospect edits do not silently update existing drafts. Revision conflicts retain user input and return actionable current-version information without disclosing inaccessible resources.

### 3.2 Implement review acceptance and exports

Implement exact-revision validation lookup, explicit warning acknowledgements, acceptance, and server-authorized export. Recheck context review version, validator version, preceding selected revisions, and membership. Follow-up text cannot serve as evidence of prior sends or prospect facts.

Produce exact selected note, single step, or three-step text output. Validate mutation origin/Fetch Metadata/content type/streamed size bounds, sanitized errors, pagination, private/no-store responses, and receipt replay authorization.

**Stage 3 test boundary:** persistence, authorization, request/response validation, and application request contracts only. For routes that request context review, generation, validation, retries, or quotes, inject deterministic job-request/Billing ports and assert the exact captured request, actor/workspace scope, idempotency behavior, response shape, and unavailable/error mapping. Do not require a running worker, model call, actual billing reservation, or settlement to pass this stage. Exercise acceptance/export against explicit persisted deterministic review fixtures; these fixtures are test-only and cannot enable production acceptance or generation.

**Exit tests:** handler contract tests for all specified routes within that boundary, plus native persistence/application tests for foreign parent IDs, malformed/oversize input, same key/different body, stale versions, persisted reload/resumption, draft saving while blocked, absent Brand, unaccepted/stale exports, exact text ordering, membership removal between read/mutation, atomic audit, and rollback. Record execution-dependent cases as assigned to later stages, not as passed here: Stage 4 proves durable admission/execution, retries and fencing with deterministic adapters; Stage 5 proves real Billing authority and settlement/recovery; Stage 6 proves configured semantic/provider execution. Stage 3 can exit without those later-stage passes, while the overall release remains gated on them.

## Stage 4 — Implement durable execution and admission

### 4.1 Implement jobs, leases, attempts, and worker entry

Implement bounded trusted CLI/internal runner, workspace-first claiming, renewable leases/fences, deadlines, attempt evidence, unknown dispatch reconciliation, and restart recovery. Load initiator/workspace from persisted jobs; do not accept arbitrary provider/workspace commands from the runner request.

Run deterministic adapters through actual persisted jobs and application services. Whole-set output stages all three candidates atomically; selective output adds one alternative. A stale result never changes selected edits. Do not count browser polling as an executor.

### 4.2 Implement free review and generation admission

Context review and claim/coherence review share free-validation capacity: two running jobs/workspace, ten new identities or explicit retry cycles/rolling minute, three attempts, 30 seconds/attempt, 120 seconds/cycle. Cached pass/block and active duplicates attach before admission counters. Explicit failed-cycle retry respects cooldown and never resets an active cycle's budget.

Implement generation limits/fingerprints and the completion matrix. Stage candidates privately; do not publish success before verified settlement and the final authorized publication transaction. Keep provider deadlines separate from unresolved financial cleanup lifetime.

**Exit tests:** native concurrent admission and duplicate clicks; cache reuse; rolling-window edges and retry-after; crash before/after dispatch; lease expiry/fenced late completion; exhausted attempts; conflict-as-block rather than retry; zero-credit review; text/context/deletion/access races; no partial whole-set output. With deterministic Billing, prove every matrix outcome; real authority proof belongs to Stage 5.

## Stage 5 — Integrate Billing and restricted financial recovery

### 5.1 Bind quote and generation obligations

Wire real quote policy and reservation authority. Persist stable request identity, reservation amount/policy and obligation/command evidence. Integrate settle/release/reverse through the Stage 0 transaction/outbox choice. Quote expiry/policy changes fail explicitly. Same-request retry reconciles the existing obligation before any paid redispatch.

### 5.2 Implement narrow reconciliation and publication

Bind the dedicated restricted system capability. It may finish/reconcile an existing obligation, release a reservation, reverse the exact unpublished debit, record cleanup, and free execution capacity. It cannot publish candidates, call models, fabricate an initiator, create reservations, or change amounts.

Serialize cancellation and publication under the workspace lock. For settle-in-flight cancellation, reconcile the debit before release/reversal; retain and alert on uncertain obligations. Only the membership-authorized finalizer may expose staged output and mark succeeded. Published success remains charged after a later edit/deletion; unpublished obsolete work has zero final charge.

**Exit tests:** actual adapter/native ledger proof with deterministic external payment/model transport only; remove initiator with held reservation; delete content with settlement pending; crash between command and acknowledgement; retry release/reversal repeatedly; both publication/cancellation orderings; no charge on failed/obsolete output; no credit debit for validation. Negative tests prove the recovery capability cannot accept arbitrary IDs/amounts or perform content work. Missing shared capability or reversal support keeps generation disabled.

## Stage 6 — Connect configured models and semantic review

### 6.1 Implement strict generation/reviewer adapters

**Entry:** Stage 4 complete and provider access configured. This development slice may proceed while Stage 5 is unfinished; use deterministic Billing only in isolated adapter tests and keep paid generation disabled.

Use versioned prompts/output schemas/settings and server-only configuration. Disable provider tools/URL retrieval. Pass selected confirmed facts, actual preceding texts, mode, and immutable captured context. Strictly bound/parse output, reject unknown fact references and wrong output shape, and assess semantic claim support rather than citation existence alone.

Implement semantic context conflict discovery, claim grounding and sequence coherence, blockers, and advisory warnings. Late conflict discovery blocks the context revision and all referencing draft eligibility. Configure provider reconciliation/cancellation behavior honestly; remote computation continuing after timeout never authorizes publication.

### 6.2 Verify real dispatch and bounded failures

**Integrated entry:** Stage 5 has passed, its real quote/reservation/settlement/reconciliation bindings are available, and 6.1 is complete. Isolated provider checks before this point are preliminary evidence only and do not satisfy the Stage 6 exit.

Exercise real configured generation in both modes and a real context/edited-text review. Record provider/model/prompt/reviewer settings and retention/cancellation constraints. Simulate transient failures, malformed output, unavailable validation, and blocked claims through controlled adapters; keep simulated and real evidence distinct.

**Exit:** actual output persists through the real job/repository/API path with real Billing bindings; isolated failures preserve drafts and cannot leak claims into accepted exports. Full quality acceptance remains Stage 8. Do not tune before Stage 0 fixture freeze.

## Stage 7 — Complete the Studio user journey

Add `/studio/outbound` and `/studio/outbound/:draftId` within Studio-owned routing and extracted outbound components. Bind to shared workspace/client helpers and persisted APIs; no fixture data or prospect text in localStorage.

Deliver brief/prospect forms, saved list/resumption, context review/conflict resolution/confirmation, mode selection, quote display, jobs, applicable candidates, live counts, save/review/accept, warnings, downstream re-review, history, deletion, and eligible copy/export with clipboard fallback. Export remains a server eligibility decision.

Abort/reject stale responses and toasts on workspace switch/signout; retain unsaved text on validation/save/conflict failure; warn on intentional navigation. On 409 show reconciliation controls without overwriting another member's version. Show validation cooldown/infrastructure recovery truthfully. Generation disabled states identify unavailable dependencies without pretending a save/generation succeeded.

**Exit browser proof:** empty workspace → manual context → conflict resolution → generation → edits → acceptance → copy/export → reload/second session; both modes and selective regeneration; over-limit draft save; downstream invalidation; newer context adoption; failed provider/retry; two-user edit conflict; zero-credit review; deletion during work; workspace switch during pending request. Include keyboard, focus/status announcements, narrow viewport, and clipboard failure. Brand remains disabled throughout required MVP acceptance. Passing these integrated browser tests completes Stage 7 and supplies its evidence to Stage 8; it does not establish overall feature acceptance or release readiness.

## Stage 8 — Verify, review, and release behind gates

### 8.1 Run combined functional and quality acceptance

Run relevant focused suites during each stage; at integration run the repository's lint, typecheck, tests, and build, plus the isolated native concurrency suites and authenticated browser journeys. Record exact commands/source/environment and distinguish unrelated baseline failures from outbound regressions. A required skipped/unavailable check is blocked acceptance, not a pass.

Run the frozen PRD gate with production settings and limits:

- 30 contexts × two modes × three independent runs = 180 generations/540 candidates. Resolve designated conflicts explicitly first. Two reviewers independently score every candidate against the PRD rubric and adjudicate disagreements. Apply all structural, grounding, per-mode 90% quality thresholds, and no-zero-score requirements.
- 40 edited-message fixtures × three fresh isolated identities = 120 independent validation trials, with distinct recorded jobs/provider invocations. All 60 invalid trials block and all 60 valid trials pass claim review.
- Separately prove same-identity concurrent attachment and completed pass/block cache reuse with no additional invocation. Pace admissions under normal limits; do not bypass caching or capacity for convenience.
- Record every attempt/failure, versions, scores and adjudication. Any release-model/prompt/validator change requires the full gate rerun specified by the PRD.

Review the final diff and test evidence against the spec's security, publication, deletion and financial-recovery invariants. Fix confirmed issues and rerun affected tests; rerun the complete model-quality gate when its versioned components change.

### 8.2 Prepare operational rollout and rollback

Apply additive migrations through the real integration process. Verify scheduler/CLI service authentication, execution budget, credentials, generation policy, active version configuration, content-free logs/metrics, and alerting on settling age/repeated validation failure/deletion cleanup. Test runner restart and unresolved-obligation recovery before admitting users.

Enable only for a controlled workspace cohort after all release gates pass. Verify one end-to-end job, settlement, acceptance and export in that environment. Expand only after checking errors, latency, obsolete-result refunds and reconciliation backlog. Deployment and any real paid operations use the authorization applicable when this plan is executed; this document alone makes no deployment claim.

Rollback disables new outbound admission/UI entry while retaining restricted obligation recovery, fences, and authorized read/delete. Preserve user data and staged billing evidence; do not drop tables or abandon held credits. Verify that turning admission off does not stop financial cleanup.

## Completion checklist and evidence ownership

| Gate | Accountable responsibility | Evidence |
| --- | --- | --- |
| Foundation | Integration/Identity | Actual source/export pins, isolated DB, migrations and shared authorization/runtime checks |
| LO1–LO2 | Creative application/UI | Durable manual input, reload/resumption and complete Brand-disabled journey |
| LO3–LO5 | Creative domain/jobs/UI | Exact modes/counts/text, candidate preservation, revisions and stale-output matrix |
| LO6/LO12 | Context/reviewer adapter | Explicit resolutions, current-context blockers, grounded claims and frozen semantic evaluations |
| LO7/LO9/LO13 | Jobs/Billing/Identity | Native deduplication, limits/deadlines, free-validation behavior and financial cleanup under crash/access loss |
| LO8 | Persistence/API/integration | Tenant/prospect constraints, membership/deletion races, restricted-capability negative tests |
| LO10/LO11 | Creative UI | Accessibility and downstream-review/current-chain export browser evidence |
| Model quality | Creative quality reviewers | 180 generation and 120 independent validation runs plus distinct cache-reuse evidence |
| Operational release | Integration/release owner | Runner, billing/provider configuration, monitoring, rollout and recovery-preserving rollback proof |

Completion requires all LO1–LO13 evidence and the fixed quality gate. An unavailable provider, shared reconciliation contract, native database, or required browser/evaluation run remains explicitly unresolved. Do not mark the feature complete because the editor works with deterministic adapters.
