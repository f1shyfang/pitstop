# Final fresh workspace grant source/native review — 2026-11-05

**Verdict: NEEDS WORK — one confirmed CI initialization mismatch remains.** Prior product/fixture findings are otherwise addressed sufficiently for this bounded source/native review. Browser/Clerk, current CI, and final competitor composition remain separate gates; this is not whole G01 acceptance.

Reviewed `/Users/mf/dev/fastlane-account-contract-20261104` at `470e9334c22cbd3438d5ac41f2d489e4c8686f49` (product95472cd8, fixes48cb4787, integrated main2bc2c0b6), draft PR96. Read prior fresh report, approved revised plan, verification report and preserved-main reproduction record/source; traced actual changed fixtures and create/grant/runtime/auth/error paths. No source edits, installs, provider calls, public DDL or Git writes. Only this report was written. Tests used the expressly allocated targets and random owned schemas.

## Finding — P1: CI prepares vector but the newly gated Identity fixture requires public pgcrypto too

`.github/workflows/ci.yml:30` initializes only `CREATE EXTENSION IF NOT EXISTS vector` in fresh `test_fastlane`. `apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:112–129` now checks **both** vector and pgcrypto are already installed in public **before** creating its isolated schema or applying migrations. CI enables this suite through TEST_DATABASE_URL_UNPOOLED.

The checked-in service/setup provides no preceding public pgcrypto installation. Canonical `drizzle/0009_performance.sql:1` creates it later, after this new preflight. Other explicit public-extension installers found in tests are gated by separate PILOT_* URLs absent from CI. Another enabled suite applying0009 first is neither deterministic nor a valid repair: with its random schema first in search_path it can install pgcrypto there, which still fails the required public-schema check. Native evidence on the preinstalled local fixture does not expose this fresh-service prerequisite mismatch.

Fix direction: initialize both extensions explicitly **WITH SCHEMA public** in the owned CI database before native suites start (e.g. the service health initialization). Retain the local fixture's no-public-DDL preflight and exact allocation guards. Run actual CI afterward. Actionlint success checks syntax, not installed extensions. This review did not pull/start the PG18 image or perform public DDL; the mismatch is confirmed by reading the workflow, preflight, migration and all candidate setup paths.

## Prior findings reassessment

### Existing fixture regressions: resolved on reviewed local source

- Advertising now constructs an explicit legacy workspace with real membership/default rows in its existing partial PGlite fixture; credential/store/port behavior and original active assertions remain. Independent rerun:6 passed,7 pre-existing todo.
- Dataset bridge tests use bounded legacy fixture construction; bridge/CAS/concurrency assertions remain. Independent native rerun:6 passed.
- Identity native fixture consumes the canonical journal, actual installed policy and shared collector schema. Actual create/replay cases remain real `createWorkspaceWithDb`; unrelated service/invitation/pagination fixtures use explicit legacy rows to avoid consuming repeated lifetime slots. Transfer/member replay assertions and all12 test bodies remain. Independent native rerun:12 passed.
- Owner provenance fixture uses full canonical journal with real authority transitions/transaction tests; unrelated workspace preparation is explicit legacy data. Independent guarded native rerun:3 passed.

The guard change is narrower than the old general native guard: loopback test_ name and connection identity are required, plus exact OID/role/port for the allocated local fixture. Provenance accepts only the prior exact retired target with its retained attestation or the new exact local name/role/address/port/OID126576/PG170011; it still refuses general application/test URL aliases. Canonical journal replaces the obsolete prefix/hash list intentionally. All schema drop operations retain the exact random name owned by that test invocation.

### Material route/native coverage: substantially resolved

Actual route suite now has4 meaningful cases, not success grant stubs. Only external actor resolution/provisioning is mocked; actual default getDb, owner authority, grant repository, collector, list/bootstrap/summary and explicit owner enrollment execute.

Verified assertions cover identical simultaneous key, capped replay, changed-name and wrong-purpose conflicts, immutable source/hash/version/slot linkage, owner membership/defaults/Identity and Billing audits/opening, audit-orphan denial, zero financial account/subscription/ledger/credit/payment/effect/adjustment state, verified-zero storage and unavailable unbound publishing capacity. Revoke/exact replay remains revoked and consumes permanent slots. Historical ungranted replay is read-only, ownership transfer uses actual backend authority, retained creator replays as member, successor explicitly enrolls, removed creator conflicts.

Final-slot create/create and create/enroll races use independent real sessions plus a held actor-preference row and observed PostgreSQL lock waits. Both create/enroll queue orders run, with one200/one409 and exactly two slots. The waiter query is database-wide rather than actor/PID-specific, so observed-order confidence assumes no other concurrent identity-preference workload in this allocated fixture; local independent run passed. It is not a production defect.

Failure suite runs actual route/default composition in a unique canonical schema. Missing installed policy yields503 with zero workspace/source/grant/slot; a genuine opening-header insert trigger fails after grant/slot/usage work; a genuine Identity creation-audit insert trigger fails before Billing. Persisted rollback assertions are substantive. Raw injected SQL failures return generic500. Not every sub-insert is independently faulted, but these representative early/late cases together with one real enclosing transaction provide meaningful coverage without requiring mirror tests for every line.

Residual boundaries are correctly reported: no independently removed collector registration, no legacy quota mismatch for a newly allocated empty workspace, no deleted-workspace lifecycle expansion, no complete malformed/auth/origin matrix added, and no capacity-owner competitor lifecycle yet. These do not independently reveal a defect in this bounded create patch. Existing guard behavior was retained.

## Production result

No new confirmed product logic defect found. New create obtains actor witness first, writes actual Identity facts, obtains actual owner context and passes the **same AppTx** and genuine witness to the shared composition's grant producer. Replay exits before owner-only grant and does not backfill historical grants or reactivate revoked state. Third-slot failure propagates within the enclosing transaction. Known persistence errors map to safe retryable503; existing Identity409 and generic unknown500 remain.

## Browser setup and cleanup review

Six named distinct purpose actors and budgets remain2/1/0/2/2/1; both Brand tests are independent and domain-read setup creates its own two workspaces. No new skip or weakened retained lifecycle/isolation/domain/Brand assertions. The prior deferred invitation skip remains before unprovisioned reserved lookups. User record persists before organization work; organization ID persists before creator assertion; session ID before token check. Flat manifest, private permissions, exact-owner cleanup,404 handling and retained failed IDs remain. No real Clerk/browser run here.

Unverified setup risk for root's browser gate: setup.spec.mjs:77 embeds full purpose plus24-character runId in the email local part, making it longer than64 characters for these purpose strings. Clerk's acceptance/rejection was not queried and is not claimed as a confirmed provider failure. A short unique email suffix while preserving full purpose metadata would avoid this risk; actual setup/browser execution must settle it.

## Independent execution on integrated reviewed source

Node24 selected via `/opt/homebrew/opt/node@24/bin`; existing dependencies only:

1. PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL → test_mvp_workspace_20261105 / OID121742 / backend_test /127.0.0.1:55484; default route suite: **4 passed**,1.33s. No DDL; owned durable rows left for DB disposal.
2. PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL and TEST_DATABASE_URL_UNPOOLED → test_identitycanonical_20261105 / OID126576; failure + native Identity + Dataset: **21 passed**. These create/drop only random owned schemas and use preinstalled public vector/pgcrypto. In the same initial command, provenance was deliberately denied by its anti-alias URL guard because its explicit URL equaled general TEST_DATABASE_URL_UNPOOLED;3 tests skipped due failed beforeAll. This was an invocation error, not counted as product failure/pass.
3. Provenance rerun alone with only its dedicated SLOWLANE_TEST_IDENTITY_PROVENANCE_DATABASE_URL_UNPOOLED: **3 passed**,2.25s. Exact local target accepted; owned schema cleaned.
4. Advertising + PGlite migrations + route unit: **20 passed,7 existing todo**,8.34s.
5. `git diff --check` and `actionlint .github/workflows/ci.yml`: passed.

The commands are `./node_modules/.bin/vitest run <the named suite paths> --maxWorkers=1` from apps/web with the above explicit environment allocations. No native skip is being passed off as proof; provenance's successful separate rerun is recorded separately. Type/lint author results were read but not independently repeated because no product source changed after the previously passing implementation and focused source/runtime verification addressed the actual review concerns.

## Missing-grant baseline evidence now supplied

Read `/tmp/mvp-workspace-grant-baseline-repro-20261105.md` and matching preserved test source. Author records exact91d97a85 core/route loaded through git show, actual default POST200 with1 workspace/0 grant/0 slot on exact OID121742, followed by trap restoration. Test source asserts target identity and scoped counts and uses only actor-provider mocking. This closes the earlier missing **supplied** runtime reproduction artifact. Reviewer did not repeat source swapping or independently witness that historical execution. Current independent route passes establish fixed behavior separately.

## Remaining disposition

Fix the CI extension initialization mismatch and obtain root's actual CI/browser proof. Root owns merge and whole-program reconciliation; final competitor composition remains the separate capacity owner's integration. Full tracked-closure guard was not run in sparse checkout and is not claimed. No source edit or external write was made by this review.

Email construction measurement (plain local string length, no provider call): lifecycle73, isolation-owner73, isolation-outsider76, domain-reads76, Brand-profile78, Brand-knowledge70 ASCII bytes before `@`. Each exceeds the standard64-byte local-part limit. This is a confirmed constructed-length observation, not an executed Clerk rejection.

## Corrective delta review — dcd4a4ad379bbbeae75d01aab6815e1794011fac

**Delta verdict: PASS for the three reviewed source corrections.** The CI initialization finding is resolved by source; prior NEEDS WORK verdict no longer describes the corrected source. Actual PG18 CI service startup/browser execution remain root's evidence gates.

- Workflow health initialization now executes both `vector WITH SCHEMA public` and `pgcrypto WITH SCHEMA public`, with ON_ERROR_STOP=1. This matches native preflight before migrations. Actionlint passes. No container/image/public-DDL execution was performed by reviewer.
- Native connection attestation permits a nonempty Docker server address only for `GITHUB_ACTIONS === "true"`, URL localhost:5432/test_fastlane and postgres role; database/current role/port checks remain. Other invocations retain loopback-server attestation and exact OID121742/126576 target rules as applicable. This bounded exception accounts for container-internal server addresses while retaining the existing caller target. No broad arbitrary remote-target allowance was added.
- Setup uses six indexed unique `slowlane-<index>-<24char-runId>+clerk_test` addresses; each current local part is46 ASCII bytes. It validates byte length and uniqueness before creating any user; full purpose remains in manifest/name metadata. Record-before-organization/assert/session handling and cleanup were unchanged. `node --check` passes. Clerk acceptance was not exercised or claimed.

No native suite repetition was necessary for this setup-only delta; substantive native/portable results above remain tied to their reviewed source pin. No edits beyond this report or provider calls.
