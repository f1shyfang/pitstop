# Brand implementation status

Status: Brand's default server composition and client uploader are bound to Creative's published implementations. Independent [Creative binding review](creative-binding-review.md) passed after the batch-boundary fix. A full native run of this latest binding remains pending. This is not a domain-completion claim.

## Verification

- Identity reference used: `c5ebf852a48513bf55a01fa99ac0bacd9d36b148`. Identity files were materialized only as test/runtime dependencies and are excluded from the Brand change.
- Creative reference used: `1b91bdc`. Creative files were materialized only as runtime/test dependencies and remain upstream-owned.
- `pnpm --filter @repo/web exec tsc --noEmit --pretty false` — passed after the Creative binding and integration fixture changes.
- `pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/creative-ready-association-adapter.test.ts` — passed 5/5 without a database harness. It uses the real Creative readiness engine with a lightweight supplied-AppTx fixture and covers 0, 50, 51, and 100 assets, preserving input order and transaction identity. The context regression verifies complete main-photo fallback inspection across 51 references for two products, including fallback past a pending first photo.
- Scoped `pnpm exec biome check` for the Brand adapter and focused test — passed with no findings.
- At the initial real-binding stage, the bound-route integration suite passed **9/9** on PGlite. It exercises the real lazy Brand composition and Creative factory using a Creative-shaped `creative_media` fixture; only Clerk `auth()` is mocked. The later batch-boundary correction passed the five focused actual-engine tests above. The fixture seeds ready rows directly and does not exercise upload or storage.
- The full PGlite suite passed 57 tests with 3 native-only cases skipped before the latest Creative binding. Full runs after the binding were killed with exit 137 before results; the shared cgroup used 6,799,265,792 of 8,589,934,592 bytes and showed 10 other PGlite servers. Further full runs were deferred after diagnosing pressure; no other domain's processes were stopped and killed attempts are not counted as passes. Treat the prior full-suite result as pre-binding evidence.
- Independent binding re-review passed the adapter/client suites **11/11** without WASM (five actual-engine adapter cases and six actual Creative upload-helper protocol cases). The uploader is injected from `brand-workspace.tsx`; it forwards abort signals to begin/finalize and part requests, fences workspace generations, and caches only verified ready references for partial retries. Deterministic signed-URL fixtures are test-only, not live storage evidence.
- Scoped Biome check exits 0 with 78 warnings, primarily non-null assertions.
- Earlier bound route tests exercise real Identity/Brand composition and AppTx while mocking Clerk `auth()` only. Coordinator reports the frozen pre-Creative-binding backend's 57-test, 9-file suite passed on native PostgreSQL 18.6 in detached checkpoint `80d2565`.
- Root reported all three native concurrency cases at `6b2f60f` passed on PostgreSQL 18.6 with independent real connections; PGlite correctly skips these cases. Its independent test review records the Promise.all overlap limitation in [native-test-review.md](native-test-review.md).
- The dedicated native race suite is `src/modules/brand/infrastructure/native-postgres-concurrency.test.ts`. Set `TEST_DATABASE_URL_UNPOOLED` (preferred) or `TEST_DATABASE_URL` to a native PostgreSQL connection and run `pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/native-postgres-concurrency.test.ts --no-file-parallelism`. It creates a random schema, applies the canonical migration with an explicit Identity workspace fixture, and drops only that schema. It detects PGlite/WASM and skips its three race cases there; skipped PGlite cases are not native evidence.
- Concurrent writes are dispatched from independent postgres.js/Drizzle pools using `Promise.all`; there are no explicit test barriers at the database lock boundary. A native pass exercises real independent sessions and outcomes, but does not prove overlap at a specific instruction. Root may add barrier-controlled races if that stronger scheduling proof is needed.
- Final independent UI source review passed, including the approved product-photo ordering control and all 11 deterministic browser scenarios. The checkpoint includes the granted Brand UI components; test-only browser adapters do not establish live provider integration.

## Integrated backend scope

The implementation includes the Brand Drizzle schema and repositories, profile/rules/promotion/products, idempotency and revision fencing, audit registration and same-transaction events, durable refresh job state and authorized runner, a hardened website extractor, product/media association persistence, and workspace-scoped APIs. Runner candidate discovery filters by the shared current-membership table before applying its bounded limit; claim and completion still recheck membership under the service workspace lock. The lazy production composition now constructs `createBrandReadyAssociationPort()` through a Brand-owned AppTx/WorkspaceId adapter; Creative readiness stays in the same supplied transaction, inspection requests are split into ordered batches of at most 50, private previews are Creative's same-origin proxy paths, stale assets map to unavailable views, and `BrandMediaAssociationError` maps to non-disclosing 404. The canonical migration is [`apps/web/drizzle/0003_brand.sql`](../../../../apps/web/drizzle/0003_brand.sql); there is no second Brand migration authority.

## Remaining integration gates

Root reports native PostgreSQL 18.6 verification of the pre-Creative-binding backend at `80d2565` and all three native concurrency cases at `6b2f60f`. These root-reported runs are not runs performed by this cloud worker and predate the latest bound Creative route integration; they do not satisfy the pending native route check or root's final combined migration review.

- Native PostgreSQL integration of the new real-Creative bound route test is pending. Its PGlite run passed 9/9, including photo attach/readiness, foreign-asset rollback, revoked-asset denial, pronunciation audio confirmation and revocation, stale-version suppression, and empty context reads with storage credentials removed.
- Creative upload routes/storage credentials are still not part of the Brand test path; media tests seed explicitly ready Creative rows. No file bytes or provider success are fabricated.
- Creative's current Brand server policy accepts `past_ad` videos only. General upload UI accepts images and videos but does not yet implement Brand past-ad attachment/classification; reviewed plans delegate final allowlists to Creative. Root must ratify the usage policy and coordinate Creative's owned association UI. The [policy handoff](past-ad-policy-handoff.md) specifies separate measured-family constraints, same-AppTx lock requirements and root's native test queue.
- Root's final combined migration/application verification remains open. The published native concurrency cases have passed as reported above; local PGlite evidence alone is not used to establish that result.
- The configured scheduler or CLI invocation for the authenticated Brand refresh runner still needs operational wiring.

For root's sequential native verification of this exact binding, use a verified isolated `TEST_DATABASE_URL` and run `pnpm --filter @repo/web exec vitest run src/modules/brand --no-file-parallelism`; `TEST_DATABASE_URL_UNPOOLED` is preferred by the native-only race suite when supplied. The complete Creative dependency pin is `1b91bdcbd2ca62bc433fdd8b0cea11093eaeb7ea`, and the Identity reference is the c5 pin above. No cloud full-suite rerun is requested under the current shared-memory limit.

## Current source hashes

SHA-256 hashes for Brand-owned source changed by the Creative binding:

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/infrastructure/creative-ready-association-adapter.ts` | `2ccc786db25861dcfe1fe20e38faf81debdc5b295969defb6713f1e3366eddcc` |
| `apps/web/src/modules/brand/infrastructure/creative-ready-association-adapter.test.ts` | `cd3d5eaf8c3472e7e655478c00b5805b90d48d33a41590f8f1048e05bcfff31d` |
| `apps/web/src/modules/brand/application/brand-media-service.ts` | `678c4ab6c4ea757eff0bd1a10f1f722faaa30ca74eaf16cc1f77d8651cd35ed8` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `bc9715577d3539f398f0df7d3ba2247ed1de8a0cb258bc1c764d5607e75d7a3a` |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `4c76d7d8d024c53532f15a4047e750f05601e9a45f057be68a188b4ade661e68` |
