# Performance consent recovery, 15 November 2026

The Analytics page now exposes Conversion attribution. Current members can read
consent, and current owners can withdraw it when Billing eligibility or
configuration is unavailable. Enabling attribution and normal analytics still
require the actual Billing entitlement. Identity's workspace lock, owner check,
CSRF and caller-owned transaction remain in force.

The existing consent component previously had no mounted entry point. Both its
handlers and the enclosing route eagerly required Billing, so a workspace could
not withdraw consent after losing eligibility. Billing now resolves lazily when
a handler requests analytics. Only consent reads and validated `enabled:false`
commands use the recovery path. Workspace-generation keys clear pending state and
prevent old responses from crossing workspace switches.

## Verification

The original exported routes independently failed six read/withdrawal cases with
HTTP 503/402. The corrected Performance suite passed 102 tests, including a native
PostgreSQL journey; 47 pre-existing specialized database cases stayed skipped.
Root independently reran the consent routes, native recovery and client tests:
23 passed. After replacing the test's machine-specific allocation with the shared
manifest guard, root reran those tests plus Analytics mounting: 28 passed.

The native test controls only the actor and database fixture. It executes the
actual exported consent, conversions and summary routes, real tenant membership,
real repositories and real Billing eligibility. It proves member read, member
write denial, outsider denial, missing/denied/expired eligibility recovery,
generation advancement, queued erasure/recompute, immediate token/linkage removal,
audit persistence and foreign-workspace isolation. A disclosed synthetic local
approved catalog/subscription allows re-enable through the real resolver; old
conversion linkage remains erased. This fixture is not a real paid subscription
or live provider result. Background processing of the queued jobs is not claimed.

```sh
NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST=/absolute/path/owned-allocation.json \
SLOWLANE_PERFORMANCE_CONSENT_DATABASE_URL=postgres://role@127.0.0.1:port/test_owned \
pnpm --filter @repo/web exec vitest run \
  src/modules/performance/presentation/consent-route.test.ts \
  src/modules/performance/infrastructure/consent-recovery.postgres.integration.test.ts \
  src/modules/performance/client/AttributionConsent.test.tsx \
  src/components/fastlane/extras.test.tsx --no-file-parallelism
```

The manifest must pin the actual owned database/server identity as described in
[native allocation verification](2026-11-15-native-allocation.md).
The native fixture uses a historical bounded domain prefix in a random schema;
whole canonical migration/catalog acceptance is a separate #12 check.

Root independently reviewed the delegated GPT-6.1 Sol high implementation and
executed the native regression. Evidence and the retained failing baseline loader
are under `/tmp/slowlane-evidence-20261115/performance-*`. The later
[real pilot browser journey](2026-11-15-pilot-analytics-browser/README.md) also
proved enable, withdrawal, reload and workspace isolation after the separate
pilot eligibility repair. No whole-domain acceptance, deployment, provider call
or production database change is claimed.

Refs #9, #13.
