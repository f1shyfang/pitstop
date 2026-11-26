#!/usr/bin/env bash
set -euo pipefail
cd /home/micha/dev/fastlane-backend-acceptance-20261115
flock -w 60 /home/micha/.cache/slowlane-backend-acceptance-20261116/native.lock env \
 PATH="/home/micha/.cache/slowlane-backend-acceptance-20261116/node_modules/node/bin:/home/micha/.cache/slowlane-backend-acceptance-20261116/node_modules/.bin:$PATH" \
 NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST=/home/micha/.cache/slowlane-backend-acceptance-20261116/evidence/advertising24-allocation.json \
 PILOT_CONNECTION_TEST_DATABASE_URL=postgresql://micha@127.0.0.1:55493/test_backend_advertising24_20261116 \
 PILOT_CONNECTION_NATIVE_REQUIRED=true \
 PUBLISHING_CREDENTIAL_TEST_DATABASE_URL=postgresql://micha@127.0.0.1:55493/test_backend_advertising24_20261116 \
 PUBLISHING_CREDENTIAL_NATIVE_REQUIRED=true \
 pnpm --filter web exec vitest run --maxWorkers=1 \
 src/modules/publishing/infrastructure/metrics-owner-meta-oauth.postgres.integration.test.ts \
 src/modules/publishing/infrastructure/pilot-oauth-routes.postgres.integration.test.ts "$@"
