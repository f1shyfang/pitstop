# Tracked research canonical native tests — frozen for review

Checkout `/Users/mf/dev/fastlane-research-protocol-tests-20261105`, branch `MichaelF/backend-research-protocol-tests-20261105`, base `45fc0c28a2cce377831de6179705a1c8aa1b3b7f`. Only the four leased files below changed. No runtime/model/SQL changes. Root later authorized the four-file commit; no push. Dependency symlinks remained read-only; no install. Next route types were generated with the canonical CLI using an inert port-1 URL, without a server; its generated next-env path change was restored, and final TypeScript passes with only owned files dirty.

## Verification

- Final full native run: **23/23 PASS** (13 existing Billing cases adapted to actual canonical families; 10 protocol cases including populated upgrade). `/tmp/research-tracked-native-final.log`.
- Final added full catalog equality assertion: **1/1 PASS**, with the other nine protocol cases intentionally filtered, `/tmp/research-tracked-native-catalog.log`. This compares relations, columns, constraints and trigger definitions across real migrator reruns, alongside identical migration journal rows.
- TypeScript: `tsc --noEmit --incremental false`, PASS, `/tmp/research-tracked-types-catalog.log` (empty successful log). Canonical Next type generation was needed for RouteContext.
- Biome: all three test TypeScript files PASS, `/tmp/research-tracked-biome-final.log`, and final catalog-only change `/tmp/research-tracked-biome-catalog.log`.
- `git diff --check`: PASS.
- Retained attempt 1: 19/20 PASS, failed only a fixture catalog assertion counting six inherited/new transaction-marker columns instead of filtering the three new protocol tables. Fixed assertion scope, no canonical SQL change. `/tmp/research-tracked-native-attempt1.log`.
- Retained attempt 2: 23/23 PASS, `/tmp/research-tracked-native-attempt2.log`.

## Concrete proof

The test helper copies the actual eighteen-entry journal and SQL files into owned temporary folders, strips only extension creation (extensions preinstalled), rewrites explicit public schema references to the unique owned namespace, and invokes the real Drizzle postgres-js migrator, including statement breakpoints. Fresh install and rerun assert eighteen journal entries, seven protocol tables, the two existing-table columns, three checks, two initially deferred operation foreign keys and three immutable transaction-marker defaults.

The populated seventeen-entry fixture contains valid/manual-contaminated/unknown provider evidence, redacted known Tavily evidence, legacy jobs with arbitrary non-UUID Billing references, scrubbed receipts, invalidation outbox, and real commercial account/link/credit lot/quote/operation/ledger rows. Eighteen-entry upgrade and rerun preserve all preexisting columns across eleven populated tables exactly; only expected source_class/accounting_protocol values are excluded from the equality snapshot and asserted separately. This commercial baseline is historical compatibility, not free-pilot new admission.

Actual owner enrollment, disclosure, storage opening collector, grant, policy, receipt and audit paths establish the admission family. The actual registered createIntelligencePilotResearchEvidenceVerifier is bound into createPilotResearchRuntime; there is no controlled-verifier proof substitution. A narrowly documented AppTx SQL seam redirects only the verifier's schema-qualified producer-facts function to the owned namespace while retaining its real SQL and returned evidence.

Coverage includes generic reserve creation plus exact replay at full quota and conflicting identity rollback; scoped exact replay at full quota; private token rejected on a foreign AppTx; callback rollback before and after actual hold/audit writes; same-AppTx usage/owner/revocation mutation rejection; absent verifier before callback; real workspace/grant/usage blocking barriers; PostgreSQL bigint baseline rejection and normalized actual terminal settlement; original reservation capture/release after grant revocation; unknown work held; real release and capture arithmetic/audits; orphan v1 reservation, reverse settlement, direct usage mutation and immutable proof/audit edits rejected.

Early delivery flush followed by same-transaction privacy erase is rejected for the named trigger and ALL. Later historical erase remains legal. Two-child competitor finalities use actual canonical tables and real grant/usage rows: first child flush holds the real prefix, pg_blocking_pids observes the second child waiting, first commits, second fails 23514 rather than leaving all-known/no aggregate. Authorization flush then same-transaction finality INSERT fails for named trigger and ALL; committed historical authorization followed by a later finality succeeds. Every asynchronous barrier is bounded, released in finally and all pending sessions drained. A separate observed workspace barrier verifies canonical delivery commit before later privacy erasure.

## Synthetic boundaries and limits

Provider responses, source text/URLs, Meta IDs, dispatch execution facts, child request/query digests and fixture semantic scope commitments are synthetic. Tests directly persist accepted producer facts under real canonical constraints; no external Tavily/Meta call, delivery transport, Clerk/auth/browser action or production admission binding is proved. This is an actual verifier/accounting/SQL foundation test, not external provider evidence or a full application producer integration. The real usable-source predicate and source-class writes are exercised with fixture content, and actual repository privacy scrubbing is used. The one public-function rewrite is test-only, preserving production source unchanged.

CI adds explicit non-skipping environment gates and both file invocations to the existing disposable PostgreSQL workflow. It uses the existing test database and extensions installed by earlier native steps; no new database or public DDL is added by this fixture. Local execution was PostgreSQL 17.11; the GitHub PostgreSQL 16 job itself has not been run in this lease. No production deployment or general-purpose migration runner proof is claimed.

## Ownership and cleanup

Each native setup independently attested database `test_identitycanonical_20261105`, OID 126576, role backend_test, address 127.0.0.1, port 55484, version 170011, datadir `/tmp/fastlane-backend-native-20261104/data` before creating its unique namespace. No public DDL or writes. Exact namespace DROP/absence assertion, all client end and owned temporary migration folder deletion completed in finally.

Final full run namespaces, all logged absent:
- research_foundation_9e1fdae3591f4ae69e22a9b14c0cafc5
- research_foundation_0c0a2aae67b14f818c0f9b25c98d31b7
- research_foundation_a481d32f196044eb940a8514f2f9f6a8

Final catalog-only namespace `research_foundation_ebbd6e7e31f94a4084fa19bf3dbdc1ea`, logged absent. Native effects are closed and the lease is released. Source reviewed by root and frozen; no further native run without coordination.

## Frozen file hashes (SHA-256)

- `0a1385aebe5946c848fa46f40c1da404f61204ccd2773741e5eb37b7a9c4208b` — `.github/workflows/brand-kit-native.yml`
- `968ebd18c12e93d4b028e57ab5f44eb6f16a1c80d017ea434413c1fed68e0496` — `apps/web/src/modules/billing/infrastructure/pilot-research-scopes.postgres.integration.test.ts`
- `9894ea345ffdd93e05d98a9fff97ebdece6ccd5ceaa59eabd4e0afd438b42031` — `apps/web/src/modules/intelligence/infrastructure/pilot-research-protocol.postgres.integration.test.ts`
- `cb95734edb6707ef9ff4a8dd19fe6f93ae8651789987e6cbdb3bbf660e1f38ea` — `apps/web/src/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture.ts`

Canonical 0023 hash exercised: `310170c9146b0b0957bc4b4a2b40283c6e0436fe5da3589d486f532a8de56de3`.

## Root review correction: mutation-sensitive same-AppTx rejection

Root correctly identified that broad outer rejects.toThrow could pass on a later deferred orphan-family violation if the intended Billing recheck regressed. Fixed the three cases: first persist the valid prepared producer/audit family, then mutate; assert exact code/message from commitInTransaction **inside the callback**, before deferred checks; finally throw a unique rollback sentinel. Usage now mutates an explicitly temporary held/known-held/version state, not an unrelated orphan reservation. No invalid interim state commits.

Final affected cases **3/3 PASS** in `/tmp/research-tracked-recheck-green2.log`. Namespace `research_foundation_e1ce73d5bfe044bd863dae66dc009e5d` dropped and absent. Initial CAS fixture forgot known-held equality and correctly failed immediately; retained `/tmp/research-tracked-recheck-green.log`, namespace `research_foundation_e7ff4b22d6894a45b81cb820675b3358` absent.

Sensitivity proof: `/tmp/research-recheck-mutation.vitest.config.mjs` applies a precise in-memory Vite transform to bypass only the actual owner recheck, asserting its source target occurs exactly once. It does not edit production source. With that mutation the corrected owner test is **RED** because commit resolves, explicitly before deferred transaction commit: `promise resolved ... instead of rejecting`. Retained `/tmp/research-tracked-recheck-mutation-red.log`; namespace `research_foundation_b5594776811045ed805fddc4f7d7adce` dropped/absent. Normal tracked CI does not load this mutation config. TypeScript/Biome rerun on the correction; no native effects remain. The earlier 23/23 full run plus catalog 1/1 and corrected delta 3/3 cover the final source; no claim of another complete 23-case rerun after this three-case-only edit.

## Authorized commit

`cb79f8d6fb7b5767b210f4bc22f6b9b58e970900` — four reviewed files only; working tree clean; no push. W01 review was reassigned/completed by design_two, so no duplicate review or live effects were performed.
