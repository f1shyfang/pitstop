# Performance pilot Analytics access — 2026-11-15

The default Performance Analytics and summary routes now accept an explicitly
enrolled current pilot workspace without a paid subscription. This closes the
eligibility binding described by the retained MVP operations inventory P1,
`mvp-pilot-policy-plan-20261029.md:66,137`, and workflow W08. It does not configure
metrics sources, credentials, provider adapters or Planning handoff dependencies.

## Authority and precedence

Billing exposes `resolvePilotAnalyticsAccessInTransaction` with the caller's
actual AppTx and a genuine Identity user or service workspace context. It
revalidates current membership and role; service access requires the genuine
`performance.jobs.run` capability and current owner. It locks only the exact
workspace grant and validates the installed canonical policy document/hash and
the grant's current policy tuple. It neither enumerates usage meters nor repairs
openings, installs policy, enrolls, reserves, creates commercial records or pays.

A present validated grant is authoritative: active allows Analytics, revoked
denies, and policy mismatch is unavailable. No grant delegates to the existing
verified commercial Analytics resolver. A revoked or inconsistent pilot grant
cannot fall through to a paid subscription. The internal policy identity carries
the actual pilot version and hash; the pilot has no fabricated paid-period end.

Performance passes genuine contexts from the default workspace route, signed
source-import route and both sync-worker entitlement checks. Permissions, tenant
locks, exact supplied transaction, source HMAC, consent and generation fences are
unchanged. Consent read and owner withdrawal continue to bypass eligibility;
enabling remains gated by actual pilot or legacy commercial eligibility.

No policy, schema, migration, meter or provider implementation changed. The
existing policy's retained Analytics access is distinct from metered operations.
The standalone browser worktree was not edited.

## Verification

The actual default summary route initially returned HTTP503 for an explicitly
enrolled workspace with no commercial records. A retained `/tmp` Vite loader
reproduces that failure using the original committed runtime and entitlement
sources against the final valid query, without reverting the shared checkout.

The canonical native suite executed 11 cases, with no skips, against the explicit
`analytics-allocation.json` database allocation. It uses the actual 18-entry
migrator, explicit owner enrollment and default public/import routes. Only actor
transport is fixture-bound; no provider is called. Each run owns and removes a
random schema.

Native checks cover owner/member reads; outsider, removed member and absent
session denial; no implicit enrollment; separately verified paid legacy fallback;
revoked pilot denial despite otherwise eligible paid records; inconsistent policy
rejection without repair/fallback; genuine, forged, wrong-purpose and revoked
service capability behavior; stale ownership; serialized grant revocation; and
an actual signed conversion import followed by revocation denial. Full before/
after snapshots of every Billing table, including commercial ledger and pilot
usage, plus audit rows prove that eligibility reads do not mutate accounting.

The policy-negative fixture temporarily disables only its owned schema's immutable
policy trigger to inject inconsistent persisted state, then restores the policy
and trigger. Separately labeled synthetic paid records test commercial backward
compatibility and revoked-pilot precedence; they never enable the positive pilot
case, which asserts zero commercial accounts, links and subscriptions.

The existing privacy lifecycle fixture now uses the canonical migration fixture
and manifest guard, rather than an incomplete legacy schema. It continues to prove
withdrawal, queued erasure, erased linkage and no resurrection after re-enable.

Focused Performance, pilot-runtime, pilot-policy and commercial consumer tests:
**20 files passed, 129 tests passed**. Three existing specialized native files /
47 tests remained skipped because their separate allocations were not supplied.
The new native eligibility suite and privacy lifecycle both executed. Web
TypeScript passed with `--noEmit --incremental false`. Scoped Biome passed with
16 existing warnings in untouched portions of the large pilot repository; no
unsafe suggested fixes or suppressions were added.

Reproduce the focused native suites with the pinned Node/pnpm runtime and:

```sh
NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST=/tmp/slowlane-evidence-20261115/analytics-allocation.json \
PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL=postgres://micha@127.0.0.1:55491/test_backend_analytics_20261115 \
SLOWLANE_PERFORMANCE_CONSENT_DATABASE_URL=postgres://micha@127.0.0.1:55491/test_backend_analytics_20261115 \
pnpm --dir apps/web test \
  src/modules/performance/infrastructure/pilot-analytics-access.postgres.integration.test.ts \
  src/modules/performance/infrastructure/consent-recovery.postgres.integration.test.ts
```

The explicit operator manifest, not the example date/database name, grants the
native allocation. Evidence and exact source hashes are recorded under
`/tmp/slowlane-evidence-20261115/analytics-*`. Root independently reviewed the
source and reran the two native suites plus entitlement and consent route tests:
37 passed, zero skipped. The read-only grant/policy path and genuine service
authority checks passed review. Browser/provider acceptance remains separate.
The implementation lane performed no external writes.
