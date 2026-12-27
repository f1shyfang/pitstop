#!/usr/bin/env bash
# Each group deliberately scopes its own fixture variables.
# shellcheck disable=SC2030,SC2031
# Sourced by brand.sh after verification of the disposable database.
for tool in ffmpeg ffprobe identify convert; do
  if ! PATH=/usr/bin:/bin command -v "$tool" >/dev/null; then
    echo "Missing $tool in the media fixture PATH. Install FFmpeg and ImageMagick." >&2
    exit 1
  fi
done

echo '== Check native old-to-new fixture diagnostics'
(
  pnpm --filter @repo/web exec biome check src/modules/brand/infrastructure/brand-kit-migration.postgres.integration.test.ts --diagnostic-level=error --max-diagnostics=200
)

echo '== Scheduled Brand jobs authentication and response limits'
(
  node --test ops/brand-jobs/worker.test.mjs
)

echo '== Brand 0013 native legacy-row upgrade (separate from pilot 0014)'
(
  export BRAND_NATIVE_UPGRADE_ACCEPTANCE=true
  pnpm --filter @repo/web exec vitest run \
    src/modules/brand/infrastructure/brand-kit-migration.postgres.integration.test.ts \
    --no-file-parallelism
)

echo '== Brand routes, repositories, and native concurrency suite'
(
  pnpm --filter @repo/web exec vitest run \
    src/modules/brand \
    --no-file-parallelism
)

echo '== Creative PostgreSQL barriers, repositories, and SQL bridge'
(
  pnpm --filter @repo/web exec vitest run \
    src/modules/creative/infrastructure/creative-asset.test.ts \
    src/modules/creative/infrastructure/creative-asset.postgres.integration.test.ts \
    src/modules/creative/infrastructure/creative-postgres.integration.test.ts \
    src/modules/creative/infrastructure/creative-sql-bridge.postgres.integration.test.ts \
    src/modules/creative/infrastructure/generation-reservation.postgres.integration.test.ts \
    --no-file-parallelism
)

echo '== Brand media request quota, revoked cleanup, and native lease contention'
(
  timeout 3m pnpm --filter @repo/web exec vitest run src/modules/creative/infrastructure/media/media-quota-runtime.integration.test.ts --no-file-parallelism
)

echo '== Free-pilot byte quota, enrollment, and recovery with actual PostgreSQL'
(
  export PILOT_STORAGE_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PILOT_CREATIVE_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PILOT_GENERATED_OUTPUT_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export CREATIVE_TERMINAL_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/billing/infrastructure/pilot-storage-quota.postgres.integration.test.ts \
    src/modules/billing/infrastructure/pilot-generated-output-quota.postgres.integration.test.ts \
    src/modules/creative/infrastructure/media/pilot-storage-runtime.postgres.integration.test.ts \
    src/modules/creative/infrastructure/custom-attachment-upgrade.postgres.integration.test.ts \
    src/modules/creative/infrastructure/media/brand-ready-media-native.postgres.integration.test.ts \
    src/modules/creative/infrastructure/generated-output-terminal.postgres.integration.test.ts \
    --no-file-parallelism
)

echo '== Brand private media upload, decode and consumer snapshots'
(
  export BRAND_MEDIA_NATIVE_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$BRAND_MEDIA_NATIVE_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/creative/infrastructure/media/brand-bytes.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

enable_extensions

echo '== Performance retention and Publishing job lease expiry and rollback'
(
  export PERFORMANCE_RETENTION_CANONICAL_URL="$TEST_DATABASE_URL"
  export PUBLISHING_FINISH_NATIVE_REQUIRED=true
  export PUBLISHING_FINISH_CANONICAL_URL="$TEST_DATABASE_URL"
  export CREATIVE_DELETION_CI_MAPPED_PORT="$POSTGRES_PORT"
  test -n "$PERFORMANCE_RETENTION_CANONICAL_URL"
  attest_database
  PERFORMANCE_RETENTION_POSTMASTER_START="$(brand_sql 'SELECT pg_postmaster_start_time()::text')"
  export PERFORMANCE_RETENTION_POSTMASTER_START
  export PUBLISHING_FINISH_POSTMASTER_START="$PERFORMANCE_RETENTION_POSTMASTER_START"
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 6m pnpm --filter @repo/web exec vitest run \
    src/modules/performance/infrastructure/retention-lease-clock.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/job-finish-lease.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Advertising runner claims, late results and owner changes'
(
  test -n "$TEST_DATABASE_URL"
  test -n "$TEST_DATABASE_NAME"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 3m pnpm --filter @repo/web exec vitest run \
    src/modules/advertising/infrastructure/operations-native.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Advertising draft edits, owner capacity and archive recovery'
(
  export ADVERTISING_CAPACITY_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$ADVERTISING_CAPACITY_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 4m pnpm --filter @repo/web exec vitest run \
    src/modules/advertising/infrastructure/pilot-campaign-capacity.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Advertising cancellation, remote stop and Publishing connection ownership'
(
  export ADVERTISING_STOP_NATIVE_REQUIRED=true
  export ADVERTISING_STOP_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PILOT_CONNECTION_NATIVE_REQUIRED=true
  export PILOT_CONNECTION_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PUBLISHING_CREDENTIAL_NATIVE_REQUIRED=true
  export PUBLISHING_CREDENTIAL_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$ADVERTISING_STOP_TEST_DATABASE_URL"
  test -n "$PILOT_CONNECTION_TEST_DATABASE_URL"
  test -n "$PUBLISHING_CREDENTIAL_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 6m pnpm --filter @repo/web exec vitest run \
    src/modules/advertising/infrastructure/metrics-metadata.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/credential-metadata-reference.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/advertising-credential-reference.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/read-only-service-vault.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/instagram-credentials.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/repository-account-status.postgres.integration.test.ts \
    src/modules/advertising/infrastructure/remote-stop.postgres.integration.test.ts \
    src/modules/advertising/infrastructure/stopping.postgres.integration.test.ts \
    src/modules/billing/infrastructure/pilot-publishing-connection.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/metrics-owner.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/pilot-connection-schema.postgres.integration.test.ts \
    --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
)

echo '== Guido Pilot admission, cancellation and dataset access'
(
  export PLANNING_PILOT_SOURCE_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$PLANNING_PILOT_SOURCE_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/planning/infrastructure/pilot-relay-admission.postgres.integration.test.ts \
    src/modules/planning/infrastructure/message-media.postgres.integration.test.ts \
    src/modules/planning/infrastructure/pilot-relay-dataset-context.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Existing-account OAuth, recovery, shared capacity, and Metrics readiness'
(
  export PILOT_CONNECTION_NATIVE_REQUIRED=true
  export PILOT_CONNECTION_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PUBLISHING_CREDENTIAL_NATIVE_REQUIRED=true
  export PUBLISHING_CREDENTIAL_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/publishing/infrastructure/account-list-pagination.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/inbox-policy-gate.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/pilot-capacity-trigger-routing.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/pilot-oauth-routes.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/pilot-oauth-recovery.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/pilot-oauth-expiry-progress.postgres.integration.test.ts \
    src/modules/advertising/infrastructure/meta-connection-lifecycle.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/metrics-owner-meta-oauth.postgres.integration.test.ts \
    src/modules/performance/infrastructure/repository.integration.test.ts \
    src/modules/performance/infrastructure/pilot-analytics-access.postgres.integration.test.ts \
    src/modules/performance/infrastructure/metrics-configuration.postgres.integration.test.ts \
    --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
)

echo '== Performance source state, sync leases and attribution leases'
(
  export PERFORMANCE_CLOCK_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$PERFORMANCE_CLOCK_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/performance/infrastructure/source-state-fencing.postgres.integration.test.ts \
    src/modules/performance/infrastructure/sync-lease-clock.postgres.integration.test.ts \
    src/modules/performance/infrastructure/attribution-lease-clock.postgres.integration.test.ts \
    --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
)

echo '== Performance consent recovery, privacy and retention workers'
(
  export SLOWLANE_PERFORMANCE_CONSENT_DATABASE_URL="$TEST_DATABASE_URL"
  export PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$SLOWLANE_PERFORMANCE_CONSENT_DATABASE_URL"
  test -n "$PERFORMANCE_PILOT_ANALYTICS_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 4m pnpm --filter @repo/web exec vitest run \
    src/modules/performance/infrastructure/consent-recovery.postgres.integration.test.ts \
    src/modules/performance/infrastructure/consent-jobs.postgres.integration.test.ts \
    src/modules/performance/infrastructure/retention-worker.postgres.integration.test.ts \
    --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
)

echo '== Scheduling races, draft edits and draft pagination'
(
  export PUBLISHING_SCHEDULING_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$PUBLISHING_SCHEDULING_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 3m pnpm --filter @repo/web exec vitest run \
    src/modules/publishing/application/scheduling.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/draft-edit.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/draft-list.postgres.integration.test.ts \
    --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
)

echo '== Planning PostgreSQL repository and relay regressions'
(
  pnpm --filter @repo/web exec vitest run \
    src/modules/planning/infrastructure/postgres.integration.test.ts \
    src/modules/planning/infrastructure/postgres-relay-store.test.ts \
    src/modules/planning/infrastructure/brand-consumer.integration.test.ts \
    --no-file-parallelism
)

echo '== Identity actor provisioning, preferences, membership, invitations and workspace recovery'
(
  export IDENTITY_CANONICAL_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export CREATIVE_DELETION_CI_MAPPED_PORT="$POSTGRES_PORT"
  test -n "$IDENTITY_CANONICAL_TEST_DATABASE_URL"
  attest_database
  IDENTITY_CANONICAL_POSTMASTER_START="$(brand_sql 'SELECT pg_postmaster_start_time()::text')"
  export IDENTITY_CANONICAL_POSTMASTER_START
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 6m pnpm --filter @repo/web exec vitest run \
    src/modules/creative/infrastructure/writing-language.postgres.integration.test.ts \
    src/modules/identity/infrastructure/native-postgres.integration.test.ts \
    src/modules/identity/infrastructure/workspace-create-pilot.postgres.integration.test.ts \
    src/modules/identity/infrastructure/workspace-create-pilot-failure.postgres.integration.test.ts \
    src/modules/identity/client/settings-preferences.postgres.integration.test.tsx \
    src/modules/identity/application/actor-preferences.postgres.integration.test.ts \
    src/modules/identity/application/service-workspace-provenance.postgres.integration.test.ts \
    src/modules/identity/application/invitation-create.test.ts \
    src/lib/auth/actor-canonical.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)
