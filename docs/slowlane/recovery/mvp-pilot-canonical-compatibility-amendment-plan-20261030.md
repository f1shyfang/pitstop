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

Only the first two candidates supply source for this proposed package. Count/storage candidates are pinned for later reconciliation; their collector paths are not allocated here. No candidate-wide cherry-pick or replacement of current main is proposed.

Current main's `apps/web/drizzle/meta/_journal.json` records seven migrations: `0000_create_users`, `0001_sudden_salo`, `0002_wakeful_mongu`, `0003_identity_foundation`, `0004_identity_dataset_bridge`, `0005_chat_history`, and `0006_recovery_domains`. Main's `0002_wakeful_mongu.sql:1` creates the vector extension. Main's existing `src/lib/db/migrations.test.ts` covers the reconciled fresh/rerun and applied-main upgrade histories with the PGlite vector extension.

The old fixture plan and support `mvp-pilot-test-authority.ts:21–74` instead freeze thirteen legacy files. That helper also requires thirteen canonical files at line2002 and the plpgsql-to-pgcrypto/plpgsql profile at lines2014–2020. Those preserved legacy SQL files are not the current journal. Changing only their names/count would omit vector provenance and the Dataset/chat/Identity bridge catalog. No old helper grant or fixture receipt authorizes the new profile.

The B1 baseline-accounting test loads the legacy chain at lines209–216. The storage candidate's Creative test at lines51–72 and Publishing test at lines47–68 do the same. Their earlier results do not establish current-main compatibility. This plan neither runs nor allocates those storage tests.

## Proposed bounded result

Reconcile B1's existing persistence and portable tests onto current main, retaining unavailable/unbound behavior. Prove in an ephemeral in-process PGlite database that the **current seven-file canonical chain plus the candidate's explicitly test-only additive pilot DDL** supports actual enrollment witness, authorized grant persistence and baseline accounting invariants. Preserve the existing pure accounting cases. This is portable source compatibility evidence, not native concurrency, real-user enrollment, default mutation binding, deployment admission or journey acceptance.

The existing `pilot-baseline-accounting.test.ts` is the allocated place for canonical PGlite coverage. Do not invent a new factory/module or a second fixture framework to make this prerequisite pass. Its test adapter may bridge PGlite's Drizzle transaction to the existing AppTx type solely at the test boundary; it must execute the real enrollment witness, Identity authorization and grant/repository SQL. Mocked Identity authorization, raw successful grant rows or a forged witness cannot count as this proof. Source-owned synthetic observation adapters remain explicitly labeled supplemental and cannot count as actual domain mutation verification.

## Exact ownership and dependency closure

All paths below are relative to the repository root. These are proposed ownership lanes, not active source GO. Each lane may edit only its listed paths after allocation; further dependencies return to Root for an explicit amendment. No two lanes own the same path.

### Lane A: thirteen B1 application paths

Import/reconcile the exact candidate source and make only compatibility corrections needed for the bounded result. Canonical PGlite setup belongs in the existing accounting test; retain the native test's default skip and refusal of inherited database URLs.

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
11. `apps/web/src/modules/billing/infrastructure/pilot.postgres.integration.test.ts`
12. `apps/web/src/modules/billing/presentation/pilot-summary.ts`
13. `apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/route.ts`

The route is the candidate's authenticated GET summary only. No POST, enrollment coordinator, grant-on-read, producer mutation activation or FirstOwner factory is included. Preserve current fixed policy/hash and unrelated accounting exports. Keep default collectors/verifiers empty and owner commit/release unavailable. FirstOwner declarations may remain descriptive types; do not claim they have an implementation.

The candidate imports its own `pilot-schema.ts`; no shared schema export is required by the inspected dependency closure. `apps/web/src/lib/db/schema.ts` is therefore **not allocated**, despite its inclusion in the older proposed B1 plan. If actual reconciliation demonstrates that a specific named reexport is necessary, Root must allocate that exact region separately; no silent schema-union expansion.

### Lane B: seven support dependencies, inert

The native B1 file imports support authority; that module imports catalog support, and the support suite/config has its own finite closure. Carry this closure explicitly rather than hiding unresolved imports or widening compilation exclusions:

1. `apps/web/scripts/recovery/mvp-pilot-test-authority.ts`
2. `apps/web/scripts/recovery/mvp-pilot-test-bootstrap.ts`
3. `apps/web/scripts/recovery/mvp-pilot-test-catalog.ts`
4. `apps/web/scripts/recovery/mvp-pilot-test-bootstrap.test.ts`
5. `apps/web/scripts/recovery/mvp-pilot-test-native-guard.ts`
6. `apps/web/scripts/recovery/mvp-pilot-test-native-guard.test.ts`
7. `apps/web/scripts/recovery/vitest.mvp-pilot-native.config.ts`

This lane imports/reconciles support source for dependency/type closure and preserves denial when authority is absent. **Current-main bootstrap/native authority remains null/unissued.** It must not repin old grants to current main, produce an executable manifest, execute bootstrap/native code, relax profile checks, or turn missing authority into success. Legacy-profile constants are not a claim that current main is accepted. If the existing helper cannot be kept inert without a code change, make the smallest explicit fail-closed compatibility correction within this lane and have that exact diff reviewed.

Actual seven-file/vector canonical-profile changes to these helpers are a later reviewed stage, not hidden inside this package. They require newly pinned SQL bytes, extension/control/script provenance, complete Dataset/chat/Identity bridge catalog expectations and a new fixture plan amendment. The original helper plan hashes/source pins remain historical, never transferable execution authority.

### Root integration/review boundary

Root integrates Lane A before resolving Lane B's dependency/type checks, then reviews the combined exact pin. This document is the only documentation path allocated by the present planning instruction. No source writer owns additional documentation, migration files, journal/snapshots, package/lock/config, Identity/lib/auth/audit/db modules, count/storage collectors, or any of the nine Intelligence caller paths. No new module is implicitly permitted.

## Ordered checks and acceptance criteria for a later source GO

These are proposed checks, not actions run by this plan.

1. Reconcile the thirteen B1 paths against current main without restoring old Identity schemas or SQL adapters. Main's `WorkspaceContext` and caller-owned AppTx remain authoritative. Preserve actual actor-before-workspace enrollment witness ordering and same-AppTx witness consumption.
2. Carry the seven inert support paths; inspect imports and confirm native tests remain skipped without explicit separate authority. Do not set live database URLs, authority files or native-run environment flags for portable checks.
3. Update the allocated baseline-accounting test to enumerate the current seven migrations in journal order, load required PGlite vector support and required test-only pilot DDL extensions, and apply the unmodified additive pilot DDL in its ephemeral database. Do not load legacy domain files after `0006_recovery_domains` or alter migration metadata. Assert the Dataset, chat and Identity bridge tables exist, so an accidentally retained legacy fixture cannot pass unnoticed.
4. Exercise real policy installation and real Actor-first enrollment/witness/Identity grant path in that ephemeral database, with owned synthetic identities and an actual `identity_operations` source row. Verify persisted grant/actor slot/opening/usage accounting and same-request replay. Verify unavailable components remain unavailable and exact lower bounds are preserved. Test wrong-context/witness and rollback failures without substituting success mocks. Keep existing baseline transition arithmetic cases. An in-process synthetic policy installation is test setup only; it grants no persistent/native/production authority.
5. Preserve default-runtime fail-closed assertions: no read-time enrollment; missing/unbound mutation verifiers cannot create successful owner capacity proofs; `mutationBindingReady` stays false for unbound capacity. Assert the FirstOwner factory is absent rather than claiming injected test ports prove it.
6. Run the allocated portable accounting/runtime tests and appropriate combined types/build checks after source GO, recording exact source pin, command, pass/fail counts and native skips. Run support portable tests only if separately included in that source GO; they must never dispatch a database/bootstrap/native action. Existing main migration tests remain unchanged and provide the canonical baseline reference. Do not install or mutate dependencies as an incidental test fix.
7. Independent source review checks the twenty-path combined diff, main Identity/AppTx compatibility, canonical PGlite setup, SQL/model coherence, unavailable arithmetic and inert default/runtime/helper behavior. Unexpected dependency/schema/export changes block this package pending amendment. Source compatibility PASS requires both meaningful canonical grant/accounting coverage and review; a typecheck alone is insufficient.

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

This document and its source audit are a10–15-minute planning task. The proposed twenty-path source compatibility package is estimated at **45–75 minutes including focused portable checks and independent review**, depending on canonical PGlite/DDL compatibility. This exceeds the user's30-minute reassessment threshold: Root must report/reassess that scope before allocation and pause for a concrete amendment if new dependencies or schema incompatibilities appear. Do not label it a quick factory implementation or let it overlap unfinished essential checks for the current feature.

After independent review, Root can allocate this compatibility package alone. A later separately reviewed helper-profile amendment can prepare execution authority; a later separately reassessed factory package can implement FirstOwner. No stage inherits native, grant, provider or quota activation authority from another stage's source PASS.
