#!/usr/bin/env bash
# Each group deliberately scopes its own fixture variables.
# shellcheck disable=SC2030,SC2031
# Sourced by brand.sh after verification of the disposable database.
enable_extensions

echo '== Creative distribution provenance and media recovery lease fences'
(
  export CREATIVE_RECOVERY_NATIVE_REQUIRED=true
  # The lease fixture needs an empty public schema and exclusive sessions.
  # This database lives only for this job's PostgreSQL service.
  docker exec "$POSTGRES_CONTAINER_ID" createdb -U brand_kit_ci test_creative_recovery_ci
  psql_target=(docker exec "$POSTGRES_CONTAINER_ID" psql -U brand_kit_ci -d test_creative_recovery_ci -v ON_ERROR_STOP=1 -qAt)
  export CREATIVE_RECOVERY_TEST_DATABASE_URL="postgres://brand_kit_ci:brand_kit_ci_password@127.0.0.1:${POSTGRES_PORT}/test_creative_recovery_ci"
  export NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST="$RUNNER_TEMP/creative-recovery-allocation.json"
  "${psql_target[@]}" -c "SELECT json_build_object('version',1,'allocations',json_build_array(json_build_object(
    'directory',current_setting('data_directory'),'version',current_setting('server_version_num'),
    'database',current_database(),'role',current_user,'port',${POSTGRES_PORT}::int,'address','127.0.0.1',
    'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()))))" > "$NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST"
  CREATIVE_RECOVERY_TEST_SERVER_ADDRESS="$SERVER_ADDRESS"
  CREATIVE_RECOVERY_TEST_POSTMASTER_START="$("${psql_target[@]}" -c 'SELECT pg_postmaster_start_time()::text')"
  export CREATIVE_RECOVERY_TEST_SERVER_ADDRESS CREATIVE_RECOVERY_TEST_POSTMASTER_START
  timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/creative/infrastructure/distribution-provenance.postgres.integration.test.ts \
    src/modules/creative/infrastructure/media/media-recovery-lease-expiry.postgres.integration.test.ts \
    --no-file-parallelism
)

echo '== Billing capture, terminal reconciliation and Provisioning projection'
(
  export CAPTURE_CANONICAL_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$CAPTURE_CANONICAL_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 6m pnpm --filter @repo/web exec vitest run \
    src/modules/billing/infrastructure/effect-runtime.postgres.integration.test.ts \
    src/modules/billing/infrastructure/capture-reconciliation.postgres.integration.test.ts \
    src/modules/provisioning/infrastructure/capture-projection.postgres.integration.test.ts \
    src/modules/provisioning/adapters/purchase-order-authority.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Billing clocks, media quota and Provisioning stock contention'
(
  docker exec "$POSTGRES_CONTAINER_ID" createdb -U brand_kit_ci slowlane_test_billing
  export TEST_DATABASE_URL="postgres://brand_kit_ci:brand_kit_ci_password@127.0.0.1:${POSTGRES_PORT}/slowlane_test_billing"
  env -u TEST_DATABASE_URL_UNPOOLED timeout 3m pnpm --filter @repo/web exec vitest run \
    src/modules/billing/application/billing-timestamp.postgres.integration.test.ts \
    src/modules/billing/application/media-quota.postgres.integration.test.ts \
    src/modules/provisioning/infrastructure/repository.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Captured Creative deletion through actual routes and default worker'
(
  export CREATIVE_DELETION_NATIVE_REQUIRED=true
  export CREATIVE_DELETION_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export CREATIVE_DELETION_CI_MAPPED_PORT="$POSTGRES_PORT"
  attest_database
  timeout 15m pnpm --filter @repo/web exec vitest run \
    src/modules/creative/infrastructure/generated-output-deletion.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)
