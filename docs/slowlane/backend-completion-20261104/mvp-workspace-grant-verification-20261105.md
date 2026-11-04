# MVP workspace grant verification report

Date: 2026-11-05. Worktree: `/Users/mf/dev/fastlane-account-contract-20261104`. Branch: `MichaelF/backend-mvp-workspace-grants-20261105`. Final commit: `48cb478796537986ab3b04ac7d7b6c270301a2ad` (`test(identity): close workspace grant acceptance gaps`). Worktree was clean after commit. Root later merged main2bc2c0b6 into this branch as470e9334; PR96 remains draft and unmerged. This report records the implementation evidence before that branch integration.

## Exact local database allocations

- Default-route acceptance and preserved-main reproduction used only `PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_mvp_workspace_20261105`, confirmed `current_database=test_mvp_workspace_20261105`, role `backend_test`, address `127.0.0.1`, port `55484`, OID `121742`. Existing canonical tables/policy were read; no schema/extension/migration DDL or cleanup ran there. Tests used unique persisted actor/workspace/operation IDs and left those rows for disposable-DB disposal.
- Legacy canonical native suites and injected failure suite used the explicit local allocation `postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105`, confirmed role `backend_test`, address `127.0.0.1`, port `55484`, OID `126576`, PostgreSQL `17.11`. The database had preinstalled public `vector` and `pgcrypto`; no public DDL was run. Native fixtures created uniquely named random schemas, applied the canonical migration journal (the advertising PGlite suite uses its existing purpose-limited partial fixture), and dropped only those exact owned schemas.
- No source `.env` was loaded; no provider or Clerk calls were made.

## Preserved-main missing-grant reproduction

Source pin: `91d97a85`. Only `apps/web/src/modules/identity/application/core.ts` and `apps/web/src/app/api/identity/workspaces/route.ts` were temporarily replaced by their exact `git show 91d97a85:<path>` contents. The actual default POST route was exercised on OID121742 with a unique test actor and normal origin/JSON headers. Command while those two files were swapped:

```sh
PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_mvp_workspace_20261105 pnpm --filter @repo/web exec vitest run src/modules/identity/infrastructure/workspace-create-pilot-baseline-repro.tmp.test.ts --maxWorkers=1
```

Result: `1 passed`. POST returned 200; SQL found exactly one workspace for the actor and zero `billing_pilot_grants` and zero `billing_pilot_actor_slots` for it. An EXIT trap restored both current source files; their current grant/error-mapping code was checked after restoration. The temporary actual-route test and reproduction record are preserved at `/tmp/mvp-workspace-grant-baseline-repro-20261105.test.ts` and `/tmp/mvp-workspace-grant-baseline-repro-20261105.md`.

## Final native and regression results

Commands run from `/Users/mf/dev/fastlane-account-contract-20261104`:

```sh
PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_mvp_workspace_20261105 pnpm --filter @repo/web exec vitest run src/modules/identity/infrastructure/workspace-create-pilot.postgres.integration.test.ts --maxWorkers=1
```

Result: 1 file passed, 4 tests passed. This is the actual default POST/list/bootstrap/summary route and production getDb/shared-composition path. It verifies identical simultaneous create replay; exact replay at cap; changed-name and wrong-purpose conflicts; third and post-revocation fresh-create denial; current-member historical replay after ownership transfer and conflict after removal; explicit owner enrollment only via its actual route; policy hash/version; verified-zero storage totals and unavailable unbound publishing capacity; owner/default/audit/source/grant/slot/opening linkage; no orphan audit; zero Billing accounts, subscriptions, ledger, credit lots, purchase payments/effects, or adjustments; GET/list/bootstrap do not grant; independent-session last-slot create/create race and create/explicit-enrollment race in both observed lock acquisition orders, each with exactly one 200, one 409, and two permanent actor slots.

```sh
PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 pnpm --filter @repo/web exec vitest run src/modules/identity/infrastructure/workspace-create-pilot-failure.postgres.integration.test.ts --maxWorkers=1
```

Result: 1 file passed, 3 tests passed. Uses full canonical migrations in a uniquely owned random schema. Cases: intentionally absent policy row (the canonical migration seed statement is omitted for this isolated test schema), a real `billing_pilot_opening_headers` insert trigger that injects a late collector persistence error, and a real `identity_audit_events` trigger that fails the workspace creation audit. Each asserts workspace/member/default/source/audit/grant/slot/opening rollback as applicable. The late raw DB exception returns the generic 500 envelope; absent installed policy is safely unavailable (503).

```sh
TEST_DATABASE_URL_UNPOOLED=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 pnpm --filter @repo/web exec vitest run src/modules/identity/infrastructure/native-postgres.integration.test.ts --maxWorkers=1
```

Result: 1 file passed, 12 tests passed. Applies the full canonical migration journal with `vector` and `pgcrypto` resolution from public, installs the actual pilot policy, and uses exact random-schema teardown. Non-enrollment Identity fixtures now create explicit legacy workspaces; actual enrollment/replay tests remain real `createWorkspaceWithDb` calls, with each real actor within its two lifetime slots.

```sh
TEST_DATABASE_URL_UNPOOLED=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 pnpm --filter @repo/web exec vitest run src/modules/identity/infrastructure/dataset-bindings.postgres.test.ts --maxWorkers=1
```

Result: 1 file passed, 6 tests passed. Dataset-specific legacy workspace fixture stays within the suite's uniquely owned schema.

```sh
SLOWLANE_TEST_IDENTITY_PROVENANCE_DATABASE_URL_UNPOOLED=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 pnpm --filter @repo/web exec vitest run src/modules/identity/application/service-workspace-provenance.postgres.integration.test.ts --maxWorkers=1
```

Result: 1 file passed, 3 tests passed. Existing exact retired PG18 target remains accepted only with its full prior attestation; the newly allocated exact OID126576 PG17 target is separately pinned. It runs the full canonical migration journal in its own random schema; unrelated provenance workspaces use explicit legacy fixtures.

```sh
pnpm --filter @repo/web exec vitest run src/modules/advertising/infrastructure/meta-connections.postgres.integration.test.ts --maxWorkers=1
pnpm --filter @repo/web exec vitest run src/modules/identity/infrastructure/pglite-migrations.test.ts --maxWorkers=1
pnpm --filter @repo/web exec vitest run src/app/api/identity/workspaces/route.test.ts --maxWorkers=1
```

Results: Advertising PGlite 6 passed, 7 existing todo; canonical PGlite migration/policy 12 passed; route unit tests 2 passed (safe unavailable mapping and 409 limit mapping). The Advertising credential lifecycle suite now constructs an explicit legacy workspace because workspace enrollment is outside that PGlite fixture’s subject/schema.

A combined regression command also passed: Advertising + PGlite migrations + route unit, 3 files passed, 20 passed, 7 existing todo. A combined native command without the separate provenance URL produced 2 files passed, 18 passed, and 1 pre-existing gated file/3 tests skipped; provenance was then rerun with its required exact env and all 3 tests passed.

Validation:

```sh
DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_mvp_workspace_20261105 pnpm --filter @repo/web exec tsc --noEmit
pnpm --filter @repo/web exec biome check src/modules/advertising/infrastructure/meta-connections.postgres.integration.test.ts src/modules/identity/application/service-workspace-provenance.postgres.integration.test.ts src/modules/identity/infrastructure/dataset-bindings.postgres.test.ts src/modules/identity/infrastructure/native-postgres.integration.test.ts src/modules/identity/infrastructure/workspace-create-pilot.postgres.integration.test.ts src/modules/identity/infrastructure/workspace-create-pilot-failure.postgres.integration.test.ts
actionlint .github/workflows/ci.yml
git diff --check
```

All passed. A full `pnpm --filter @repo/web typecheck` attempt without an explicit `DATABASE_URL` stopped at Next type generation because repository env validation requires it; reran TypeScript directly with the already validated disposable test URL as above. `next-env.d.ts` was restored after the earlier `next typegen` invocation. No generated files remain changed.

## Required plan gate reconciliation

| Gate | Evidence | Limit |
|---|---|---|
| 1. Actual create route, reads, provenance and zero financial state | Native route asserts actual POST/list/bootstrap/summary; workspace, owner membership, defaults, source operation, creation/grant/opening audit, permanent slot; exact policy version/hash; verified-zero storage and unavailable publishing; all requested financial tables zero. | In-process auth is mocked only at the existing actor-provider boundary; no Clerk proof. |
| 2. Idempotency and slot rules | Same-key concurrent and capped replay, changed payload, wrong-purpose key, third fresh key and fresh key after revoke; rollback/no orphan facts; historical missing-grant replay remains read-only for current member. | Deleted workspace tombstone semantics were not changed or newly tested. |
| 3. Contention and actor separation | Real independent sessions block on `identity_preferences`; create/create final slot and create/explicit-enrollment both lock orders; each one 200/one 409 and exactly two slots. Separate actor cases/races pass. | These tests assert outcome/no timeout, not a separate measured latency budget beyond configured lock/statement timeouts. |
| 4. Failure rollback | Missing installed policy, late real opening collector write failure, and real creation audit write failure all leave no partial state. | The late collector failure injects at opening-header persistence while the actual shared collector/composition executes. No separate missing collector registration or legacy quota mismatch injection was added. Newly allocated workspaces have no preexisting legacy data to mismatch; that case pertains to existing-workspace enrollment. Owner/default/source/grant/slot/usage/Billing-audit sub-write failure triggers were not each independently injected. |
| 5. Revoke, transfer and permanent slots | Revoked exact replay does not reactivate; fresh create remains denied; original creator replays as current member after transfer and conflicts after removal; recipient obtains a slot only through actual explicit enrollment. | No deletion/refill product behavior was introduced. |
| 6. Historical replay/read-only routes | Historical ungranted exact replay gives no grant/slot; owner explicit enrollment uses actual route; bootstrap/list/summary reads do not create grant writes. | Cross-tenant/context misuse and full member/outsider route matrix remain covered by existing Identity/Pilot tests and were not repeated in this create-specific route suite. |
| 7. Storage/capacity | Empty workspace summary reports verified zero storage and unavailable publishing capacity; actual production composition is called. | Capacity worker’s competitor create/replay/archive lifecycle awaits its separate composition integration; not counted here. |
| 8. Route guards | Existing route unit tests preserve 503/409 semantics; native calls use valid origin/JSON/auth-boundary actor. | Malformed-body, unauthorized actor, and origin-guard matrix were not expanded in this patch; root will assess existing guard tests separately. |

## CI/browser status

The only CI workflow edit is the approved PostgreSQL 18 service image pin `pgvector/pgvector:0.8.7-pg18-bookworm` and a health check that executes `CREATE EXTENSION IF NOT EXISTS vector` in `test_fastlane`. `actionlint` passes. No actual GitHub Actions run was available here, so PG18 service readiness still needs CI evidence. Local native evidence is PostgreSQL 17.11 and is labeled separately.

No Slowlane browser or real Clerk run was performed; root owns that separately gated journey after merged-source review. These source/native results are not whole MVP-W01 or G01 acceptance.
