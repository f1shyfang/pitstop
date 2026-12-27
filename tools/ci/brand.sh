#!/usr/bin/env bash
set -euo pipefail

suite=${1:?missing native suite}
case "$suite" in
  core|creative-deletion|research|linked-draft) ;;
  *) echo "Unknown native suite $suite" >&2; exit 2 ;;
esac
if [[ ! "$POSTGRES_PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$POSTGRES_PORT < 1 || 10#$POSTGRES_PORT > 65535 )); then
  echo 'Expected a mapped PostgreSQL port' >&2
  exit 1
fi
base="postgres://brand_kit_ci:brand_kit_ci_password@127.0.0.1:$POSTGRES_PORT"
export TEST_DATABASE_NAME=test_brand_kit_ci
export DATABASE_URL="$base/brand_kit_ci" DATABASE_URL_UNPOOLED="$base/brand_kit_ci"
export TEST_DATABASE_URL="$base/$TEST_DATABASE_NAME" TEST_DATABASE_URL_UNPOOLED="$base/$TEST_DATABASE_NAME"
# The separate Actions reporting steps load Next's validated server config.
# Keep the manual extractor and those reports on the same disposable service.
if [[ -n ${GITHUB_ENV:-} ]]; then
  printf '%s\n' "DATABASE_URL=$DATABASE_URL" "DATABASE_URL_UNPOOLED=$DATABASE_URL_UNPOOLED" \
    "TEST_DATABASE_URL=$TEST_DATABASE_URL" "TEST_DATABASE_URL_UNPOOLED=$TEST_DATABASE_URL_UNPOOLED" \
    "TEST_DATABASE_NAME=$TEST_DATABASE_NAME" >> "$GITHUB_ENV"
fi
SERVER_ADDRESS=$(docker inspect "$POSTGRES_CONTAINER_ID" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
[[ -n "$SERVER_ADDRESS" ]]

brand_sql() {
  docker exec "$POSTGRES_CONTAINER_ID" psql -U brand_kit_ci -d "$TEST_DATABASE_NAME" -v ON_ERROR_STOP=1 -qAt -c "$1"
}

enable_extensions() {
  brand_sql 'CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pgcrypto;'
}

attest_database() {
  export CREATIVE_DELETION_CI_SERVER_ADDRESS="$SERVER_ADDRESS"
  CREATIVE_DELETION_CI_SERVER_IDENTITY="$(brand_sql "SELECT json_build_object('directory',current_setting('data_directory'),'version',current_setting('server_version_num'),'database',current_database(),'role',current_user,'port',current_setting('port')::int,'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()))")"
  export CREATIVE_DELETION_CI_SERVER_IDENTITY
  CREATIVE_DELETION_CI_EXTENSION_VERSIONS="$(brand_sql "SELECT json_object_agg(e.extname,e.extversion) FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname IN ('vector','pgcrypto') AND n.nspname='public'")"
  export CREATIVE_DELETION_CI_EXTENSION_VERSIONS
}

(cd apps/web && node scripts/verify-brand-ci-database.mjs)
pnpm --filter @repo/web db:migrate
docker exec "$POSTGRES_CONTAINER_ID" psql -U brand_kit_ci -d brand_kit_ci -v ON_ERROR_STOP=1 \
  -c "SELECT extversion FROM pg_extension WHERE extname = 'vector'"

# Each test group runs in a subshell so fixture opt-ins never leak to later tests.
# shellcheck disable=SC1090
source "tools/ci/brand-$suite.sh"
