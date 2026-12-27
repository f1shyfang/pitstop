#!/usr/bin/env bash
# Each group deliberately scopes its own fixture variables.
# shellcheck disable=SC2030,SC2031
# Sourced by brand.sh after verification of the disposable database.
enable_extensions

echo '== Pilot enrollment, competitor capacity and grant recovery'
(
  export PILOT_ENROLLMENT_NATIVE_REQUIRED=true
  export PILOT_ENROLLMENT_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PILOT_CAPACITY_CANONICAL_URL="$TEST_DATABASE_URL"
  test -n "$PILOT_CAPACITY_CANONICAL_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/billing/infrastructure/pilot-enrollment-clock.postgres.integration.test.ts \
    src/modules/billing/infrastructure/pilot-first-owner-capacity.postgres.integration.test.ts \
    src/modules/billing/infrastructure/pilot-first-owner-capacity.commit-failure.postgres.integration.test.ts \
    src/modules/billing/infrastructure/pilot-competitor-recovery.postgres.integration.test.ts \
    src/modules/billing/infrastructure/pilot-competitor-recovery-contract.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Intelligence terminal transactions, real lease expiry and rollback'
(
  export INTELLIGENCE_TERMINAL_SCHEMA_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$INTELLIGENCE_TERMINAL_SCHEMA_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 7m pnpm --filter @repo/web exec vitest run \
    src/modules/intelligence/infrastructure/terminal-persistence.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Research and Planning canonical workflows and Billing scope regressions'
(
  export PILOT_RESEARCH_NATIVE_REQUIRED=true
  export INTELLIGENCE_TEST_DATABASE_CONFIRMED=1
  export PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PILOT_RESEARCH_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PLANNING_CAMPAIGN_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PLANNING_PILOT_SOURCE_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  test -n "$PLANNING_CAMPAIGN_TEST_DATABASE_URL"
  test -n "$PLANNING_PILOT_SOURCE_TEST_DATABASE_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 15m pnpm --filter @repo/web exec vitest run \
    src/modules/intelligence/infrastructure/bound-routes.integration.test.ts \
    src/modules/intelligence/infrastructure/database.integration.test.ts \
    src/modules/intelligence/infrastructure/pilot-research-protocol.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/pilot-research-admission.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/pilot-research-execution.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/pilot-research-route.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/pilot-capacity-evidence.test.ts \
    src/modules/intelligence/infrastructure/pilot-competitor-execution.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/pilot-research-worker.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/legacy-research-protocol-isolation.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/planning-research-schema.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/planning-research-workflow.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/planning-default-delivery.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/planning-invalidation-failure-lock.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/planning-invalidation-retry.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/terminal-query-retention.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/erasure-suppression.postgres.integration.test.ts \
    src/modules/intelligence/infrastructure/content-retention.postgres.integration.test.ts \
    src/modules/billing/infrastructure/pilot-research-scopes.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/calendar-read.postgres.integration.test.ts \
    src/modules/planning/infrastructure/campaign-lifecycle.postgres.integration.test.ts \
    src/modules/planning/infrastructure/relay-worker-recovery.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Billing summary authorization and owner bootstrap races'
(
  export BILLING_SUMMARY_CANONICAL_URL="$TEST_DATABASE_URL"
  test -n "$BILLING_SUMMARY_CANONICAL_URL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 3m pnpm --filter @repo/web exec vitest run \
    src/modules/billing/infrastructure/summary.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)

echo '== Provisioning job ownership, routing and replay'
(
  export PROVISIONING_TUPLE_CANONICAL_URL="$TEST_DATABASE_URL"
  export CREATIVE_DELETION_CI_MAPPED_PORT="$POSTGRES_PORT"
  test -n "$PROVISIONING_TUPLE_CANONICAL_URL"
  attest_database
  PROVISIONING_TUPLE_POSTMASTER_START="$(brand_sql 'SELECT pg_postmaster_start_time()::text')"
  export PROVISIONING_TUPLE_POSTMASTER_START
  env -u TEST_DATABASE_URL -u TEST_DATABASE_URL_UNPOOLED timeout 5m pnpm --filter @repo/web exec vitest run \
    src/modules/provisioning/infrastructure/ordinary-job-tuple.postgres.integration.test.ts \
    --no-file-parallelism --disableConsoleIntercept
)
