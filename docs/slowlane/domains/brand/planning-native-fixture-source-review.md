# Planning native fixture schema update — source review

Date: 26 October 2026 UTC. Independent reviewer `/root/creative_review`, Sol medium as dispatched. **SOURCE PASS** for the single frozen test file below. No implementation source was edited. Native acceptance requires a hosted rerun and is not established by local skips or PGlite.

Independently retrieved the previous file from `f1shyfang/fastlane-proj` at run commit `772ac909` through the GitHub connector and verified Git blob SHA-1 `a604bbde93033df6af7f17c6ac79daf845b9aee5`; observed previous SHA-256 `5b80af076b9a1c66a0619b9eec10c19550254d392ce053a05054c8986327f574`. The complete diff adds only fixture migration extraction/application and a nine-column assertion to the Relay test. Existing repository calls, claim/reconciliation queries, concurrency assertions, fake authorization boundary and settlement assertions are unchanged.

The extraction begins at the first `ALTER TABLE planning_briefs` in canonical migration 0013 and ends before its `-- Creative persists Brand capture` marker. With the actual frozen SQL this includes all Planning brief/request/attempt column additions and all six snapshot identity/size checks, preserving the intervening canonical statement-breakpoint comments. It includes no Brand/Creative DDL and rejects missing section markers. It copies no private version of the DDL and changes no canonical migration.

The test applies 0005 and this exact section within the same native `begin` transaction, with `SET LOCAL search_path` fixed to a fresh random test schema. The subsequent information_schema query is explicitly filtered by that schema and checks the exact nine table/column pairs across briefs, requests and request attempts. Both PostgreSQL connections still use that isolated schema for each transaction, and cleanup still drops only the random fixture schema and closes both sessions. The first two unrelated tests keep their original 0005 fixtures.

The previous Relay claims/expired-fence/unknown-outcome assertions remain intact: concurrent claims yield one work item; expired execution is fenced; uncertain dispatch preserves its remote operation and reservation; recovery acquires a new lease; no capture/release effect is invented. Bringing the fixture up to the actual store's current schema therefore permits the existing behavior checks to run rather than removing a failing query or weakening the expected behavior. This partial-DDL fixture is not represented as combined migration acceptance; that remains the separate canonical migration suite's responsibility.

## Actual local checks

- `pnpm --filter @repo/web exec tsc --noEmit --pretty false`: passed with no diagnostics.
- `pnpm exec biome check apps/web/src/modules/planning/infrastructure/postgres.integration.test.ts --reporter=json`: exit 0; 0 errors, 0 warnings; no fixes.
- `pnpm --filter @repo/web exec vitest run src/modules/planning/infrastructure/postgres.integration.test.ts --no-file-parallelism`: **1 file skipped, 3 tests skipped**, Vitest 4.1.12, 361 ms. TEST_DATABASE_URL is absent; no native run is claimed.
- Independent PGlite smoke executed actual 0005 plus the identical current extraction, within a local isolated schema transaction. Observed exactly **9/9 expected columns and 6/6 canonical snapshot identity/size constraints**, with no non-Planning DDL in the excerpt. This verifies fixture DDL applicability, not native concurrency or application/Identity/provider acceptance.

## Frozen boundary and read-only DDL dependencies

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/planning/infrastructure/postgres.integration.test.ts` | `e6101eb0ec119e5b631ad15281f7685507e904ad369f227f6b0c892fada3320a` |
| `apps/web/drizzle/0005_planning.sql` (read-only dependency) | `82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330` |
| `apps/web/drizzle/0013_brand_demo_refresh_admission.sql` (read-only dependency) | `5ad9ef814520f3991d43546bf42dc8e4618d1a0a98461e48cfd285ef01618825` |

Production query source `postgres-relay-store.ts` remains `7a585e7d924e874bd9cf166f63f965d05c482491ffec7eda819dc800a1e4a2da`; no query code change is part of this test-only fix. Later changes to the fixture or extraction source require a fresh review. No production database, migration application, paid provider, deployment or full-release acceptance was performed.
