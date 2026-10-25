# Brand implementation status

Status: backend implementation passed final independent GPT-6.1 Sol medium review at the source manifest in [final-backend-review.md](final-backend-review.md). This is not a domain-completion claim.

## Verification

- Identity reference used: `c5ebf852a48513bf55a01fa99ac0bacd9d36b148`. Identity files were materialized only as test/runtime dependencies and are excluded from the Brand change.
- `pnpm --filter @repo/web exec tsc --noEmit --pretty false` — passed.
- `node /workspace/scratch/5f6d83cf0414/run-brand-pglite.mjs pnpm --filter @repo/web exec vitest run src/modules/brand/ --no-file-parallelism` — passed, 57 tests across 10 files; the three native-only race cases were skipped on the embedded PostgreSQL wire harness.
- `pnpm --filter @repo/web exec biome check --reporter=summary src/modules/brand src/app/api/brand src/app/api/internal/brand drizzle/0003_brand.sql src/components/fastlane/brand.tsx` — passed with 77 lint warnings, primarily existing non-null assertions.
- Bound route tests exercise the real default Identity/Brand composition and AppTx while mocking Clerk `auth()` only. Database evidence is PGlite, not native multi-connection PostgreSQL; native integration remains a release gate.
- Coordinator separately reports the frozen backend's 57-test, 9-file suite passed on native PostgreSQL 18.6 in detached checkpoint `80d2565`. That run predates the new native concurrency file and does not establish results for its three explicit cross-connection race cases.
- The dedicated native race suite is `src/modules/brand/infrastructure/native-postgres-concurrency.test.ts`. Set `TEST_DATABASE_URL_UNPOOLED` (preferred) or `TEST_DATABASE_URL` to a native PostgreSQL connection and run `pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/native-postgres-concurrency.test.ts --no-file-parallelism`. It creates a random schema, applies the canonical migration with an explicit Identity workspace fixture, and drops only that schema. It detects PGlite/WASM and skips its three race cases there; skipped PGlite cases are not native evidence.
- Concurrent writes are dispatched from independent postgres.js/Drizzle pools using `Promise.all`; there are no explicit test barriers at the database lock boundary. A native pass exercises real independent sessions and outcomes, but does not prove overlap at a specific instruction. Root may add barrier-controlled races if that stronger scheduling proof is needed.
- Final independent UI source review passed, including the approved product-photo ordering control and all 11 deterministic browser scenarios. The checkpoint includes the granted Brand UI components; test-only browser adapters do not establish live provider integration.

## Integrated backend scope

The implementation includes the Brand Drizzle schema and repositories, profile/rules/promotion/products, idempotency and revision fencing, audit registration and same-transaction events, durable refresh job state and authorized runner, a hardened website extractor, product/media association persistence, and workspace-scoped APIs. Runner candidate discovery filters by the shared current-membership table before applying its bounded limit; claim and completion still recheck membership under the service workspace lock. The canonical migration is [`apps/web/drizzle/0003_brand.sql`](../../../../apps/web/drizzle/0003_brand.sql); there is no second Brand migration authority.

## Remaining integration gates

- Creative has not yet exposed the compatible same-AppTx ready-asset lock, private preview, and association-limit adapter. Brand media and pronunciation audio stay unavailable until that adapter is connected.
- Creative upload composition is still pending; Brand does not claim product-photo or audio bytes are uploaded or ready.
- Native PostgreSQL multi-connection concurrency evidence is still required. The local PGlite harness is serial and does not establish that gate.
- The configured scheduler or CLI invocation for the authenticated Brand refresh runner still needs operational wiring.
