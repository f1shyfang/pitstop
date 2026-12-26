#!/usr/bin/env bash
# Run from repository root. These tests compare server identity (including
# inet_server_addr and port), so the server itself must listen on loopback.
set -euo pipefail
port=55507
image=pgvector/pgvector:0.8.7-pg18-bookworm@sha256:38681dc6eaf55308e2a4c6de392d131652dcfac70e1263e35cd9b5ea3fe39782
export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
if [[ ${GITHUB_ACTIONS:-} == true ]]; then echo "::add-mask::$POSTGRES_PASSWORD"; fi
export PGPASSWORD="$POSTGRES_PASSWORD"
manifest=$(mktemp)
container=
cleanup() {
  if [[ -n "$container" ]]; then docker stop "$container" >/dev/null; fi
  unlink "$manifest"
}
trap cleanup EXIT
container=$(docker run --rm -d --network host -e POSTGRES_PASSWORD "$image" \
  postgres -h 127.0.0.1 -p "$port" -c max_locks_per_transaction=256)
docker inspect "$container" --format 'Parity server {{.Id}} image {{.Image}}'
# Require the final server in this exact container, not an existing listener
# on the host or the temporary Unix socket used for initialization.
for _ in {1..60}; do
  if docker exec "$container" pg_isready -p "$port" -U postgres -q; then break; fi
  sleep 1
done
socket_identity=$(docker exec "$container" psql -X -p "$port" -U postgres -Atc \
  "SELECT current_setting('listen_addresses'),pg_postmaster_start_time(),current_setting('server_version_num')")
[[ $socket_identity == "127.0.0.1|"*"|180007" ]]
psql=(docker exec -e PGPASSWORD "$container" psql -X -h 127.0.0.1 -p "$port" -U postgres -v ON_ERROR_STOP=1)
tcp_identity=$("${psql[@]}" -Atc "SELECT host(inet_server_addr()),pg_postmaster_start_time(),current_setting('server_version_num')")
[[ $tcp_identity == "$socket_identity" ]]
for db in test_parity_canonical test_parity_model; do
  "${psql[@]}" -c "CREATE DATABASE $db"
  "${psql[@]}" -d "$db" -c "CREATE EXTENSION pgcrypto VERSION '1.3'; CREATE EXTENSION vector VERSION '0.8.7'"
done
"${psql[@]}" -Atc "
  SELECT json_build_object('version',1,'allocations',json_agg(json_build_object(
    'database',datname,'directory',current_setting('data_directory'),
    'version',current_setting('server_version_num'),'role',current_user,
    'port',inet_server_port(),'address',host(inet_server_addr()),'oid',oid::text)))
  FROM pg_database WHERE datname IN ('test_parity_canonical','test_parity_model')" > "$manifest"
export NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST="$manifest"
url="postgres://postgres:$POSTGRES_PASSWORD@127.0.0.1:$port"
export SCHEMA_PARITY_CANONICAL_DATABASE_URL="$url/test_parity_canonical"
export SCHEMA_PARITY_MODEL_DATABASE_URL="$url/test_parity_model"
export DATABASE_URL="$SCHEMA_PARITY_CANONICAL_DATABASE_URL"
export DATABASE_URL_UNPOOLED="$SCHEMA_PARITY_CANONICAL_DATABASE_URL"
export SCHEMA_PARITY_NATIVE_REQUIRED=true
unset TEST_DATABASE_URL TEST_DATABASE_URL_UNPOOLED POSTGRES_PASSWORD PGPASSWORD
pnpm --filter @repo/web db:migrate
pnpm --filter @repo/web exec vitest run src/lib/db/schema-parity --no-file-parallelism
