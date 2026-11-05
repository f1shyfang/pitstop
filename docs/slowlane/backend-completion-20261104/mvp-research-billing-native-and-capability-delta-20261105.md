# Billing research native boundary and reviewed capability repair — 2026-11-05

Checkout `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`; uncommitted. Added only `billing/infrastructure/pilot-research-scopes.postgres.integration.test.ts` for native work. After Root explicitly reopened ownership to repair independent P2, changed only repository + private scope + existing controlled reservation test. No SQL/migration/schema/composition/Intelligence/product activation, index, commit, external/provider/Clerk or browser changes. New runtime remains unbound.

## Native outcome: bounded accounting boundary PASS

Final exact source run `/tmp/research-billing-native-final.log`: **1 file,13/13 passed,no skips**,11:34:07,duration1.71s. Initial native run also13/13 passed (`/tmp/research-billing-native-1.log`). No native effects remain active. Root notified before owner04 proceeded. No subsequent native queries/runs after Root's sequencing instruction.

Executed only with explicit `PILOT_RESEARCH_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105` and Node24 PATH. No generic URL fallback or application environment override. Before any fixture DDL, both read-only psql and the test attested:

- PostgreSQL data_directory `/tmp/fastlane-backend-native-20261104/data`
- server_version_num170011 (PostgreSQL17.11)
- database `test_identitycanonical_20261105`, OID126576
- role backend_test, address127.0.0.1, port55484
- vector/pgcrypto already installed

Each run creates only its own newly generated `pilot_research_<UUID>` schema. The test mirrors **all17 journal entries**, from actual canonical chain through0022, strips only preinstalled-extension creation and rewrites schema qualification into its owned schema as the existing native fixture does. This is current-chain fixture initialization, not a new research migration or populated-upgrade proof. Direct Drizzle instance receives the scoped postgres client and actual combined schema; every application command receives its genuine outer AppTx. No global getDb/env fallback or public DDL.

Cleanup after every suite runs in nested finally: close scoped client; DROP only that run's exact generated schema; assert the exact namespace is absent; close bootstrap; restore stubbed synthetic service capability environment. Passing suite includes that cleanup assertion. No broad schema drop or other fixture cleanup. PostgreSQL owns no outstanding connection from this test after completion.

## What the13 cases prove

1. Actual generic reserve creates one20-unit hold/line, exact replay at full quota returns same receipt with unchanged usage/version/audit/counts, conflicting replay rolls back.
2. Scoped one-unit reservation plus generic19-unit hold reaches20; scoped exact replay adds nothing. A token presented with a second genuine AppTx is rejected; original tx can still commit it.
3–4. Callback failure before and after Billing commit rolls back fixture producer evidence, reservation, line, usage/version and real audit writes together.
5–7. Actual same-AppTx usage exhaustion (via real generic reserve), owner transfer, and grant revoke after preparation reject scoped commit and roll back the whole callback. Original owner/active grant and original accounting image remain.
8–9. Original held reservation settles through actual registered controlled verifier after grant revocation for capture and release. Real Drizzle bigint totals are asserted. The historical call shape `applyVerifiedPilotSettlementLine(..., actualBigintUsage,...)` predictably throws invalid_units; the actual corrected repository settlement succeeds with exactly used1/held0 or used0/held0. No reviewed source was temporarily edited to manufacture a baseline. Exact evidence replay adds no audit/version/facts or accounting effects.
10. Missing verifier rejects before callback and leaves complete accounting image unchanged.
11–13. Workspace, grant and research usage prefix locks are acquired before producer callback work. A separate native backend tries each exact row; the observer queries that backend's `pg_blocking_pids` and sees the first transaction PID before gate release. Then both drain and exactly one held unit/reservation remains. These are observed barriers, not Promise.all timing claims. Gates/deadlines release in finally and all pending transaction promises drain.

Verifier caveat: `controlled_research_facts` is a fixture-only table in the owned schema. The controlled verifier reloads actual reservation/workspace/operation/policy/research-line bindings and its explicit fixture fact, then derives its fixed line. This tests the Billing registered-verifier and database-decoding boundary; **it is not the actual Intelligence producer verifier, child plan, delivery predicate or final aggregate proof**. No new production research schema is claimed. Existing canonical guards remain enabled, but future bidirectional research producer/reservation guards, native vertical admission/dispatch/content/finality/reconciliation, and actual provider/browser acceptance remain pending.

## Independent-review P2 repair

Read `/tmp/mvp-research-billing-independent-review-20261105.md`. Added a controlled final-binding-read gate after completed prefix locks. Using a genuine service capability, disabled intelligence.jobs.run while that SELECT awaited, then released it. Producer callback intentionally remains fresh (no settle) and would record producer writes. Before repair the new test failed because the promise resolved and callback ran: `/tmp/research-billing-binding-race-before.log` preserves the failure.

Minimal fix: recheck genuine capability immediately after awaited binding SELECT in repository, plus immediately before invoking the terminal callback in the private scope. No rejection of otherwise valid fresh/unknown callbacks, no signature changes or new public knobs. This closes the identified gap without pretending scope freshness means finality.

After repair `/tmp/research-billing-binding-race-after.log`: **4 controlled files,52/52 passed**,700ms; includes the new race test and all prior scope/reservation/runtime/pure accounting tests. Callback never runs and no fixture producer/Billing writes occur under the disabled capability. Final native13/13 run executed against that repaired source.

`tsc --noEmit --incremental false` exit0, empty `/tmp/research-billing-native-types-final.log`. Biome exit0 across four changed files,16 pre-existing repository warnings retained (`/tmp/research-billing-native-biome-final.log`); new native file lint clean. `git diff --check` exit0. Initial native lint-only failure retained in `/tmp/research-billing-native-biome-1.log`, corrected in owned test without altering behavior.

## Final changed-delta SHA256

- pilot-repository.ts `0e4c72784ff383c700560fab049c83a4f28a05c3defa916b49238bef6ad007b5`
- pilot-research-scope.ts `665286fa7f9474ed56b7c2f3ae2e06762f530ec51ea7286fabd521eecf728ece`
- pilot-research-reservation.test.ts `766617df5ddf3a052f3f4cbd5a709da08f559b9affc337175982e281527c4ec3`
- pilot-research-scopes.postgres.integration.test.ts `4146730df6643ba794d1857528bfebbdd1d6c01b87c65940ef27a9496f090627`

Other three Billing implementation/test hashes remain as reported in `/tmp/mvp-research-billing-implementation-20261105.md`. Root's independent delta review and complete vertical/native-SQL acceptance remain required. No whole-feature/MVP PASS.
