# Pilot canonical compatibility prerequisite

30 October 2026. **PLAN ONLY.** This document proposes the next bounded source compatibility package after the current WorkspaceProvider feature finishes its essential checks. It does not allocate implementation, run tests, install SQL, issue fixture authority, activate quota, or bind a default registry. Independent plan review and Root source allocation remain required. The original [first Intelligence owner-binding plan](mvp-intelligence-pilot-owner-binding-plan-20261029.md), [fresh fixture plan](mvp-fresh-pilot-schema-fixture-plan-20261029.md), and [capacity backing amendment](mvp-capacity-backing-amendment-20261029.md) remain preserved; this document records their new-main prerequisite rather than silently changing their authority.

## Pins and observed source

The comparison baseline is integrated main `1ef214ccd5528e5ced54afcac2a7257774a96ca6`. Candidate commits below are unintegrated inputs, not acceptance checkpoints for this baseline.

| Candidate | Exact commit | Relevant material |
| --- | --- | --- |
| B1 persistence | `88bd16271ad9c386f4223b05296ce254643a9b9a` | Persistent schema, accounting, enrollment witness, runtime and tests |
| Test support | `4e70c7ee3730f4c53b4d7cec05ff836964ca03d1` | Seven fixture/guard support files |
| Count composition | `f831db854697ee425620e6cff4ff6e485f5e4527` | Intelligence evidence and Intelligence/Planning/Advertising opening collectors |
| Storage composition | `60043d68732d4edffe3e6519dab4d4e0a52d5491` | Creative storage and Publishing opening collectors |

Only twelve application paths from the B1 persistence candidate supply source for this proposed package. Its native test and all test-support/count/storage paths are pinned for later reconciliation and are not allocated here. No candidate-wide cherry-pick or replacement of current main is proposed.

Current main's `apps/web/drizzle/meta/_journal.json` records seven migrations: `0000_create_users`, `0001_sudden_salo`, `0002_wakeful_mongu`, `0003_identity_foundation`, `0004_identity_dataset_bridge`, `0005_chat_history`, and `0006_recovery_domains`. Main's `0002_wakeful_mongu.sql:1` creates the vector extension. Main's existing `src/lib/db/migrations.test.ts` covers the reconciled fresh/rerun and applied-main upgrade histories with the PGlite vector extension.

The old fixture plan and support `mvp-pilot-test-authority.ts:21–74` instead freeze thirteen legacy files. That helper also requires thirteen canonical files at line2002 and the plpgsql-to-pgcrypto/plpgsql profile at lines2014–2020. Those preserved legacy SQL files are not the current journal. Changing only their names/count would omit vector provenance and the Dataset/chat/Identity bridge catalog. No old helper grant or fixture receipt authorizes the new profile.

The B1 baseline-accounting test loads the legacy chain at lines209–216. The storage candidate's Creative test at lines51–72 and Publishing test at lines47–68 do the same. Their earlier results do not establish current-main compatibility. This plan neither runs nor allocates those storage tests.

## Proposed bounded result

Reconcile B1's existing persistence and portable tests onto current main, retaining unavailable/unbound behavior. Prove in an ephemeral in-process PGlite database that the **current seven-file canonical chain plus the candidate's explicitly test-only additive pilot DDL** supports actual enrollment witness, authorized grant persistence and baseline accounting invariants. Preserve the existing pure accounting cases. This is portable source compatibility evidence, not native concurrency, real-user enrollment, default mutation binding, deployment admission or journey acceptance.

The existing `pilot-baseline-accounting.test.ts` is the allocated place for canonical PGlite coverage. Do not invent a new factory/module or a second fixture framework to make this prerequisite pass. Its test adapter may bridge PGlite's Drizzle transaction to the existing AppTx type solely at the test boundary; it must execute the real enrollment witness, Identity authorization and grant/repository SQL. Mocked Identity authorization, raw successful grant rows or a forged witness cannot count as this proof. Source-owned synthetic observation adapters remain explicitly labeled supplemental and cannot count as actual domain mutation verification.

## Exact ownership and dependency closure

All paths below are relative to the repository root. This is the proposed exact source allocation, not active source GO. A writer may edit only these listed paths after allocation; further dependencies return to Root for an explicit amendment.

### Twelve B1 application paths

Import/reconcile the exact candidate source and make only compatibility corrections needed for the bounded result. Canonical PGlite setup belongs in the existing accounting test. Do not import the native test.

1. `apps/web/src/modules/billing/application/pilot-baseline-accounting.ts`
2. `apps/web/src/modules/billing/application/pilot-baseline-accounting.test.ts`
3. `apps/web/src/modules/billing/application/pilot-enrollment-lock.ts`
4. `apps/web/src/modules/billing/application/pilot-ports.ts`
5. `apps/web/src/modules/billing/application/pilot-service.ts`
6. `apps/web/src/modules/billing/infrastructure/pilot-repository.ts`
7. `apps/web/src/modules/billing/infrastructure/pilot-runtime.ts`
8. `apps/web/src/modules/billing/infrastructure/pilot-runtime.test.ts`
9. `apps/web/src/modules/billing/infrastructure/pilot-schema.sql`
10. `apps/web/src/modules/billing/infrastructure/pilot-schema.ts`
11. `apps/web/src/modules/billing/presentation/pilot-summary.ts`
12. `apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/route.ts`

The route is the candidate's authenticated GET summary only. No POST, enrollment coordinator, grant-on-read, producer mutation activation or FirstOwner factory is included. Preserve current fixed policy/hash and unrelated accounting exports. Keep default collectors/verifiers empty and owner commit/release unavailable. FirstOwner declarations may remain descriptive types; do not claim they have an implementation.

The candidate imports its own `pilot-schema.ts`; no shared schema export is required by the inspected dependency closure. `apps/web/src/lib/db/schema.ts` is therefore **not allocated**, despite its inclusion in the older proposed B1 plan. If actual reconciliation demonstrates that a specific named reexport is necessary, Root must allocate that exact region separately; no silent schema-union expansion.

### Native test and seven helpers remain outside integration

The sole support-helper import is in candidate `apps/web/src/modules/billing/infrastructure/pilot.postgres.integration.test.ts:39`. Excluding that native file leaves the twelve application paths coherent without importing the seven helpers below. Preserve the native test and all helpers in their existing candidate branches; do not integrate, edit or execute them in this package. No stub, compilation exclusion or shared schema export is needed to conceal a dependency.

1. `apps/web/scripts/recovery/mvp-pilot-test-authority.ts`
2. `apps/web/scripts/recovery/mvp-pilot-test-bootstrap.ts`
3. `apps/web/scripts/recovery/mvp-pilot-test-catalog.ts`
4. `apps/web/scripts/recovery/mvp-pilot-test-bootstrap.test.ts`
5. `apps/web/scripts/recovery/mvp-pilot-test-native-guard.ts`
6. `apps/web/scripts/recovery/mvp-pilot-test-native-guard.test.ts`
7. `apps/web/scripts/recovery/vitest.mvp-pilot-native.config.ts`

These seven helpers total12,368 lines in the reviewed candidate and remain outside this source integration. **Current-main bootstrap/native authority remains null/unissued.** Do not repin old grants to current main, produce an executable manifest, execute bootstrap/native code, or relax profile checks. Legacy-profile constants are not a claim that current main is accepted.

Actual seven-file/vector canonical-profile changes to these helpers are a later reviewed stage, not hidden inside this package. They require newly pinned SQL bytes, extension/control/script provenance, complete Dataset/chat/Identity bridge catalog expectations and a new fixture plan amendment. The original helper plan hashes/source pins remain historical, never transferable execution authority.

### Root integration/review boundary

Root integrates and reviews only the twelve-path application package. This document is the only documentation path allocated by the present planning instruction. No source writer owns additional documentation, migration files, journal/snapshots, package/lock/config, Identity/lib/auth/audit/db modules, native tests/helpers, count/storage collectors, or any of the nine Intelligence caller paths. No new module is implicitly permitted.

## Ordered checks and acceptance criteria for a later source GO

These are proposed checks, not actions run by this plan.

1. Reconcile the twelve B1 paths against current main without restoring old Identity schemas or SQL adapters. Main's `WorkspaceContext` and caller-owned AppTx remain authoritative. Preserve actual actor-before-workspace enrollment witness ordering and same-AppTx witness consumption. Confirm no dependency on the excluded native test/helpers; do not set database URLs, authority files or native-run flags for portable checks.
2. Update the allocated baseline-accounting test to migrate the current seven-file journal using PGlite with explicit vector and pgcrypto extension support, then apply the candidate's unchanged additive pilot DDL in its ephemeral database. Do not load legacy domain files after `0006_recovery_domains` or alter migration metadata. Assert `dataset_workspaces`, `chat_conversations` and `identity_dataset_bindings` exist, so an accidentally retained legacy fixture cannot pass unnoticed.
3. Add canonical portable tests exercising real `installPilotPolicyInTransaction`, `beginPilotEnrollmentInTransaction`, `requireWorkspaceInTransaction` and grant/repository SQL on the same actual AppTx, with owned synthetic actors/workspaces and an actual `identity_operations` source row. Verify persisted grant, permanent actor slot, opening and usage accounting; actor-slot limits/permanence and same-request replay must not create duplicate grants/slots or reset usage. An in-process policy installation is test setup only; it grants no persistent/native/production authority.
4. Add canonical portable negative tests for wrong actor/context, copied witness and cross-AppTx witness reuse, plus rollback nonpersistence after a staged grant/accounting failure. Check relevant tables before and after denial/rollback: no surviving grant, actor slot, opening or usage mutation. Do not replace real Identity authorization or witness consumption with success mocks.
5. Add assertions that unavailable components remain unavailable with exact known used/held lower bounds. Verify default `mutationBindingReady` remains false; authorized reads do not grant or create actor slots; missing/unbound mutation verifiers cannot issue successful owner capacity proofs; and the FirstOwner factory remains absent. No test-injected adapter is evidence of an actual mutation binding.
6. Existing seven baseline tests and four runtime tests do not already prove all these cases. The five pure arithmetic cases and raw-row DDL guard remain supplemental; neither is canonical grant-path proof. New tests required by items2–5 belong in the two existing allocated test files. Run their focused portable suite and appropriate combined types/build checks after source GO, recording exact source pin, commands and pass/fail counts. Existing main migration tests remain unchanged as the canonical baseline reference. No native/helper tests or dependency changes are included.
7. Independent source review checks the twelve-path combined diff, main Identity/AppTx compatibility, canonical PGlite setup, unchanged additive SQL/model coherence, unavailable arithmetic and default fail-closed behavior. Unexpected dependency/schema/export changes block this package pending amendment. Source compatibility PASS requires the new meaningful canonical grant/accounting tests and review; a typecheck or historical eleven-test receipt is insufficient.

PGlite cannot establish cross-session row-lock waits, native Postgres constraint behavior, real provider authorization, filesystem/driver guard enforcement or deployment compatibility. Native/helper authority and all included journey acceptance remain OPEN after this package passes.

## FirstOwner factory ABI proposals remain held

The subsequent factory work remains the separately estimated **2–4-hour** feature, followed by caller integration/review. Before it is allocated, independently review and freeze these concrete proposals against the reconciled source:

- A fixed same-AppTx raw Intelligence receipt preflight, covering the exact composite key regardless of expiry before resource UUID generation or quota hold. Do not use the ordinary24-hour receipt shortcut or the final resource evidence reader as preparation.
- The fifth `actualAuditId` verifier argument proposed by the owner-binding plan. B1 must reload and validate that exact audit; a supplied UUID is a locator, not proof. Count-owned four-field evidence stays unchanged unless separately amended.
- The fixed server-owned HMAC/intent handoff and operation parser, with existing Intelligence digest semantics and no caller-selectable callback registry or arbitrary canonical string interpreted as authority.
- An explicit successfully recorded blocked-tombstone result, distinct from thrown failures and ordinary conflict. The transaction must return normally to commit only the authorized tombstone/audit before the HTTP boundary emits409; failed audit/commit must not masquerade as committed denial.
- Opaque prepared/proof handle scope and lifetime: same actual AppTx, actual current Identity context and fixed operation/request/resource/backing; copied, cross-transaction, cross-actor, stale or consumed handles fail closed. Define consumption/replay behavior before publishing a callable factory ABI.

None is implemented or accepted merely because the candidate exports an interface. Keep default registry and all other producer mutations unbound. The nine-path Intelligence caller allocation remains blocked until an actual reviewed factory and fixed source adapter exist. No Identity access-successor work is included.

## Duration and next decision

This document and its source audit are a10–15-minute planning task. The lean twelve-path source compatibility package is estimated at **35–55 minutes including the new portable negative/replay tests, focused checks and independent review**, depending on canonical PGlite/DDL compatibility. This exceeds the user's30-minute reassessment threshold: Root must report/reassess that scope before allocation and pause for a concrete amendment if new dependencies or schema incompatibilities appear. The excluded native test/helpers and their seven-file/vector profile amendment have no implementation estimate or allocation in this package. Do not label this a quick factory implementation or let it overlap unfinished essential checks for the current feature.

After independent review, Root can allocate this compatibility package alone. A later separately reviewed helper-profile amendment can prepare execution authority; a later separately reassessed factory package can implement FirstOwner. No stage inherits native, grant, provider or quota activation authority from another stage's source PASS.
