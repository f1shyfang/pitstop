<!-- Remote snapshot: MichaelF/slowlane-publishing at 3cd5073bcad1fe4e25d7fab51ee43378b038eb89; pending independent verification. -->

# Publishing recovery handoff — 2026-10-26

This is a docs-only recovery checkpoint, not domain completion or implementation approval. New implementation is held for root's recovery integration/review gate. No implementation, dependency, migration, branch deletion, force push, provider call or test execution occurred while preparing this handoff.

## Source and publication identity

- Repository: https://github.com/f1shyfang/fastlane-proj
- Existing owned branch: `MichaelF/slowlane-publishing`.
- Runtime/code source confirmed pushed: **`bd7d68fcedf8416effe31a18cd61cf9875952ed4`**.
- Its tree: `53d7e18791a6fb6a431441fd72efef085d8cd41f`.
- This handoff is the only intended change after that source. Its full commit SHA is reported to root after the branch update and remote-ref verification; a document cannot embed its own content-addressed commit SHA.
- Root's separate local composition owner/branch: `publishing_composition_finish`, `MichaelF/slowlane-publishing-composition`. Do not duplicate that writer. The last GitHub ref lookup for that branch returned 404; no unpublished local composition work is claimed pushed.
- Root relayed test-correction pin `a88fbf1` and integration pin `c0fa89a`. These are abbreviated identifiers supplied in chat, not full SHAs independently recovered here and not included in this branch by this handoff.

GitHub ref, commit object, relevant source files and published directory listings were read successfully. The saved pre-disconnection tool-store checkpoint keys were unavailable on recovery. Filesystem-only modifications cannot be recovered or certified using those reads.

## Execution and model availability

On this checkpoint attempt, no task-usage or `cloud_environment.environment_status` tool was exposed. The single harmless checkout request was:

```text
workdir: /workspace/scratch/3658eeba0e3f/fastlane-proj
command: git status --short --branch
result: No usable execution environment is available. Wait for an environment to become available before using this tool.
```

No environment dump, TLS bypass, proxy/CA/auth change or sandbox bypass was attempted. Root's reported ordinary usage allowance does not establish this task's runtime readiness; task-specific usage could not be checked.

Required routing remains GPT-6.1 Sol medium for planning and independent reviews, GPT-6 Luna high for implementation, then independent GPT-6.1 Sol medium review. Recovery read-only reviewer `/root/publishing_recovery_review` was successfully launched explicitly with `model: gpt-6.1-sol`, `reasoning_effort: medium`, `fork_turns: none`, and completed. No model-capacity rejection was observed for that launch. No Luna was restarted because root owns the current implementation work; current Luna capacity was therefore not tested. No substitution is authorized.

## What is confirmed recoverable

At the runtime source SHA above, GitHub contains:

- Reviewed PRD, specification and implementation plan, their review records, contract alignment and vault/provider review records under this directory.
- Publishing migration `apps/web/drizzle/0007_publishing.sql`, owned Drizzle schema/repository, immutable approval/time/lifecycle helpers, persisted OAuth/credential/job primitives, actual provider transport/adapters and deterministic tests.
- Lazy Identity-bound local CRUD/OAuth composition and route files, plus CalendarClient and ConnectionsClient.
- Reviewed encrypted credential vault and genuine user-Actor supplied-AppTx entry. Vault source blob `046bfd7cc85ff79a0c4c3a0cd41908dcb61968e7`; secrets blob `4f5503afd5be43b7ceed897b08c96a2f75b5ba8c`.
- The known OAuth route collision and incomplete bindings described below. Presence of code is not end-to-end acceptance.

Context records later unpublished placement services/routes, OAuth fixes, owner/service capacity contract changes and draft `oauth-code-review.md`, dispositions and placement review. These are **local/context-only and currently unverified/unrecoverable**. Their presence, exact bytes, local commit identifiers and publication are not claimed. Do not recreate them blindly over root's composition work.

## Independent review state

Latest independent review target: **`bd7d68fcedf8416effe31a18cd61cf9875952ed4`**, reviewed by the recovery Sol medium agent using GitHub source. Verdict: **recovery gap assessment only; incomplete implementation; no tests or domain approval**. Its verified gaps are recorded below.

Last bounded code PASS: `credential-vault-review.md`, final vault-only review, published by checkpoint `bec339717048e5f61ba1007687772dba15a8f137` and retained at bd7. The review itself records local HEAD `90d3f3841f892d7ab6723da59f4ba18b2f801378` plus exact inspected blobs because the working tree was advancing. It approves the supported standalone wrappers and genuine user-Actor existing-AppTx entry only. Existing service-context/supplied-AppTx binding remained unsupported at that reviewed snapshot. No whole-domain PASS exists.

Plan gate PASS is preserved in `implementation-plan-review.md` against plan SHA-256 `5cfd42ebc0964fab9aa73782270eb36a194b02b9d07eb2cb4c4eb2ca9fecff08`. This is a document hash, not a runtime code commit.

Pending findings and boundaries:

1. Root's active composition work owns conflicting sibling OAuth routes, static provider callback plus persisted state/workspace binding, real owner/service Billing capacity composition, and credential resolution. bd7 still has `billingCapacity = null` and a four-field evidence contract that does not satisfy Billing's stronger terminal worker verifier.
2. `domain/time.ts:91–92` subtracts 15 minutes for executionDeadline. Deadline must be scheduled instant plus 15 minutes; job notBefore must remain the scheduled instant.
3. Published application/route tree lacks the persistent edit/review/confirm/reschedule/cancel workflow and actual bounded publication runner/dispatch/reconciliation/CLI. Repository claim/fence/effect-marker primitives are present; orchestration is not.
4. CalendarClient reads drafts, lacks a dated calendar DTO/range flow, and renders the same scheduled list for each selected day. SchedulePanel, publication summary and server public consumer exports are absent from the published tree.
5. Creative ready/version/retention/range integration and Performance authorized account/placement/outcome/credential consumers remain unfinished at bd7. Website consent currently displays unavailable; integrate the producer-owned component rather than duplicate analytics.
6. OAuth client candidate/select paths must move with root's route fix.
7. Prior unpublished placement-review findings included same-workspace nested transaction deadlock, stale review consent, lifecycle/duplicate scheduling CAS, inbox audience mismatch, mutation guards and member permissions. These remain **context-reported checks for recovery**, not independently inspected fixed code.

Disposition correcting stale planning/review wording: ordinary organic publication must not acquire invented delivery prices or credit reserve/capture charges. Use the configured Publishing entitlement/social-connection capacity contract. Generation credits belong to Creative. The recovery review's suggested delivery-Billing requirement is withdrawn as superseded by root's explicit instruction.

## Test evidence ledger

No tests ran during this recovery checkpoint. Historical results below must not be relabeled a fresh pass at bd7 or at this docs-only head.

| Provenance / source | Exact command or command availability | Result and limit |
| --- | --- | --- |
| Independent vault review, published review record; historical moving snapshot, exact tested commit not recorded | `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/secrets.test.ts src/modules/publishing/infrastructure/pglite.test.ts` | 2 files / 6 tests passed at that earlier snapshot. Supplemental PGlite, not native PostgreSQL. |
| Author dispositions at bd7; earlier moving snapshot, tested commit not frozen | `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/secrets.test.ts --pool=threads --maxWorkers=1` | Author reported 3 passed. |
| Same author dispositions | `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/pglite.test.ts --pool=threads --maxWorkers=1` | Author reported 4 passed. Later review appendix relays author 5/5; exact later invocation/commit not independently recoverable. |
| Same author dispositions | `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/bound-routes.integration.test.ts --pool=threads --maxWorkers=1` | Author reported 4 passed. Later review appendix relays author 6/6; exact later invocation/commit not independently recoverable. |
| Same author dispositions | `pnpm --filter @repo/web exec tsc --noEmit` | Author reported passed at the earlier working snapshot, not current integrated source. |
| Independent vault review / later coordinator history | Combined focused run and later bound-route rerun; complete command/source pin not retained | SIGKILL; **not passed**. Later author passes do not erase these failures. |
| Later author report retained in vault review | OAuth/provider pair; exact complete command and tested commit unavailable | 2 files / 16 tests reported passed; contextual author evidence only. |
| Earlier coordinator typegen attempt; moving source | `DATABASE_URL=postgresql://127.0.0.1:1/slowlane_typegen pnpm --filter @repo/web typecheck` | Next typegen succeeded, then moving-source TypeScript errors were found; subsequent author direct-tsc pass was reported. This is no whole-app current PASS. Validation-only URL was not a test DB. |
| Root relay: combined `af9ace0` with Publishing bd7; integrated full SHA and exact invocation not supplied | Vitest full suite; exact command unavailable | 482 passed / 4 failed / 76 skipped. Both Publishing OAuth cases failed ENOENT before workflow due migration fixture path. Other failures Billing/Provisioning. |
| Root relay: separate test corrections through abbreviated `a88fbf1`; exact integrated test SHA/command not supplied | Whole Publishing OAuth tests | 2/2 passed after root's path/key fixture corrections. Do not duplicate those fixes or claim they are on this branch. |
| Root relay: later pre-followup full suite; exact SHA/command unavailable | Full Vitest invocation unavailable | 495 passed / 2 failed. No final full-suite PASS claimed. |
| Root relay: later integrated schema/native work; exact SHA/command unavailable | Ordered DDL verification | 158 tables / 4 enums passed. Not a claim that Publishing multi-connection/workflow tests passed. |
| This checkpoint / bd7 | Native Publishing transaction/concurrency tests, browser journeys, live-provider acceptance | **Unrun here**. Root reported all-domain real-browser count 0 because Next startup failed. No live publishing or paid effects occurred. |

Root also relayed all seven Creative/Planning native tests passed; that is cross-domain evidence, not a Publishing test result. Exact commands/full source pins for root results must be supplied by root's verification ledger before final acceptance; unavailable details are explicitly not reconstructed.

Heavy/native/PGlite full sweeps remain root-local and sequential. Do not repeat cloud memory-killed runs or count skips as passes. Native cloud PostgreSQL was previously blocked by UID0-only sandbox ownership/user-switch constraints; do not retry those known failures. Root's isolated native PostgreSQL is the integration test authority. Any future native test uses explicit TEST_DATABASE_URL (and unpooled variant where needed), never production or an implicit DATABASE_URL fallback.

## Workers and recoverability

The recovered live-agent list contained no original planner/implementation/reviewer workers; only the coordinator was active before the new read-only recovery review. Historical worker assignments were publishing_planner, publishing_prd_review, publishing_spec_review, publishing_plan_review, publishing_implementation, publishing_provider_review and publishing_vault_review. Their pushed artifacts are recoverable from GitHub; former runtime/working-tree state cannot currently be inspected. Do not restart overlapping writers.

The new recovery reviewer is completed and made no code/file changes. Root's local Luna composition worker remains exclusive owner of its assigned completion slice. Its current process state, unpublished files and results are root-relayed only, not inspected from this chat.

## Next bounded work package and hold

1. Root publishes its stable composition code pin and reviewed test-correction domain commits. Recover/compare any surviving old checkout changes before merging; do not overwrite root's work or assume absent local drafts were pushed.
2. Independent GPT-6.1 Sol medium source review checks callback state/workspace/actor binding, client paths, same-AppTx owner capacity lifecycle, stronger worker lease/fence/provider evidence, vault authorization and no nested transactions. Root runs focused real bound-route/OAuth and startup tests on that exact pin.
3. Record findings/dispositions and root test commands/full SHAs. Then root assigns the next non-overlapping Luna high package for remaining placement/runner/UI/producer bindings; this handoff itself does not begin that phase.
4. Fresh independent full-domain Sol medium review and meaningful native/browser tests remain required after completion. Missing live credentials/API permissions must stay explicit acceptance gaps, never fake provider success.

**HOLD new implementation for root's recovery integration/review gate.** All ten domains remain required; Publishing is not complete.
