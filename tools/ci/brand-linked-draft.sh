#!/usr/bin/env bash
# Each group deliberately scopes its own fixture variables.
# shellcheck disable=SC2030,SC2031
# Sourced by brand.sh after verification of the disposable database.
echo '== Genuine generated media through saved draft, review, and publication'
(
  export CREATIVE_DELETION_NATIVE_REQUIRED=true
  export CREATIVE_DELETION_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export CREATIVE_DELETION_CI_MAPPED_PORT="$POSTGRES_PORT"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  enable_extensions
  attest_database
  timeout 12m pnpm --filter @repo/web exec vitest run \
    src/modules/publishing/infrastructure/linked-draft-workflow.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/generated-content-revision.postgres.integration.test.ts \
    --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
)

echo '== Controlled YouTube and TikTok publication, recovery and settlement'
(
  export PILOT_CONNECTION_TEST_DATABASE_URL="$TEST_DATABASE_URL"
  export PILOT_PUBLISHING_V2_DRAFT_SQL=src/modules/publishing/infrastructure/staging/0032_provider_aware_publication_v2.sql
  test -n "$PILOT_CONNECTION_TEST_DATABASE_URL"
  test -f "apps/web/$PILOT_PUBLISHING_V2_DRAFT_SQL"
  export PILOT_RESEARCH_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  timeout 6m pnpm --filter @repo/web exec vitest run \
    src/modules/publishing/infrastructure/pilot-publication.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/tiktok-publication-schema.postgres.integration.test.ts \
    src/modules/publishing/infrastructure/tiktok-publication.postgres.integration.test.ts \
    --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
)
