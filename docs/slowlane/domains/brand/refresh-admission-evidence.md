# Brand refresh admission implementation evidence

## Implemented behavior

- Refresh receipt replay is checked against database time before profile locking, cleanup, or admission limits.
- New admissions are serialized by the existing workspace mutation and profile lock. Active-job cleanup fences by workspace, status, and job revision; it increments the revision and clears the claim token and lease.
- An expired first-claim queue is terminalized by the worker using a database-clock predicate. The final claim update repeats the age predicate after its locked row selection; if it fails at the boundary, a second fenced update marks the row expired.
- Admission denials do not add receipts or generic queued audit rows. Cleanup is committed with a user audit event attributed to the currently authorized actor and an enum-only reason. The response is returned after commit.
- Active-job responses include the existing workspace job ID. Rate-limit responses include a positive `retryAfterSeconds` field and matching `Retry-After` header.
- Refresh history is retained; this change does not delete jobs or increment the Brand profile knowledge revision.

## Regression coverage added

- The database repository suite covers first-claim expiry at the 15-minute boundary and verifies terminal status, revision increment, cleared lease/token, and `QUEUE_EXPIRED`.
- The route integration suite covers matching receipt replay before active-job conflict, scoped conflict fields, committed stale-queue cleanup before a 429, truthful audit actor/reason, no receipt on denial, and both retry response forms.
- The route tests are PostgreSQL-gated by `TEST_DATABASE_URL`.

## Checks and limits

- TypeScript syntax transpilation passed for the eight implementation and test files using the installed TypeScript compiler API.
- Targeted Vitest command passed: `./node_modules/.bin/vitest run src/modules/brand/presentation/audit.test.ts src/modules/brand/infrastructure/drizzle-brand-repository.test.ts src/modules/brand/presentation/brand-route.integration.test.ts` produced 1 passed test and 18 skipped database tests because `TEST_DATABASE_URL` was unset.
- `./node_modules/.bin/tsc --noEmit --pretty false` did not pass. Its diagnostics are in unrelated files: missing generated `RouteContext` types in Intelligence routes, pre-existing snapshot-test argument types, Brand client test DOM element typing, and Creative repository test union narrowing. It reported no diagnostics in the changed refresh-admission files.
- PostgreSQL-backed route/repository behavior was not executed. This evidence records source review and available static/test checks only; it does not establish runtime database behavior or release acceptance.
