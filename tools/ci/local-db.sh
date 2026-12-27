#!/usr/bin/env bash
# One invocation owns one fresh server. No caller-supplied database URLs.
set -euo pipefail
suite=$1
pg18=pgvector/pgvector:0.8.7-pg18-bookworm
container=
cleanup() {
  if [[ -n $container ]]; then docker rm -f "$container" >/dev/null; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

case "$suite" in
  web-[123])
    # Identity compares inet_server_addr() and inet_server_port() to the URL.
    # Use host networking like schema parity, with an unused loopback port.
    port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
    password=$(openssl rand -hex 24)
    user=postgres db=test_fastlane
    container=$(docker run --rm -d --network host -e POSTGRES_PASSWORD="$password" \
      -e POSTGRES_DB="$db" "$pg18" postgres -h 127.0.0.1 -p "$port")
    ;;
  social|core|creative-deletion|research|linked-draft)
    if [[ $suite == social ]]; then
      user=postgres db=social_ci image=$pg18
      password=$(openssl rand -hex 24)
    else
      user=brand_kit_ci db=brand_kit_ci image=pgvector/pgvector:pg16
      password=brand_kit_ci_password
    fi
    port=5432
    container=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_USER="$user" \
      -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB="$db" "$image")
    ;;
  *) exit 2 ;;
esac

# The temporary server used by initdb only listens on a Unix socket.
for _ in {1..60}; do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -p "$port" -U "$user" -d "$db"; then break; fi
  sleep 1
done
sql=(docker exec "$container" psql -X -v ON_ERROR_STOP=1 -p "$port" -U "$user" -d "$db")
started=$("${sql[@]}" -Atc 'SELECT extract(epoch FROM pg_postmaster_start_time())')
if [[ $suite != web-* ]]; then
  mapping=$(docker port "$container" 5432/tcp)
  [[ "$mapping" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
  port=${BASH_REMATCH[1]}
fi
base="postgres://$user:$password@127.0.0.1:$port"
# Refuse a different local listener, even if it accepts the fixture password.
(cd apps/web && node --input-type=module - "$base/$db" "$started" <<'JS'
import postgres from "postgres";
import { strictEqual } from "node:assert";
const sql = postgres(process.argv[2], { connect_timeout: 5 });
try {
  const [row] = await sql`SELECT extract(epoch FROM pg_postmaster_start_time())::text AS started`;
  strictEqual(row.started, process.argv[3], "Expected the owned PostgreSQL server");
} finally {
  await sql.end();
}
JS
)
case "$suite" in
  web-*)
    "${sql[@]}" -c 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public'
    export TEST_DATABASE_URL_UNPOOLED="$base/$db" DATABASE_URL="$base/postgres"
    tools/ci/check.sh web "${suite#web-}/3"
    ;;
  social)
    export POSTGRES_CONTAINER="$container" SOCIAL_TEST_BASE="$base" DATABASE_URL="$base/$db"
    tools/ci/social.sh
    ;;
  *)
    export POSTGRES_CONTAINER_ID="$container" POSTGRES_PORT="$port"
    tools/ci/brand.sh "$suite"
    ;;
esac
