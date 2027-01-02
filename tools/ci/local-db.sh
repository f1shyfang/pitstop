#!/usr/bin/env bash
# One invocation owns one fresh server. No caller-supplied database URLs.
set -euo pipefail
suite=$1
pg18=pgvector/pgvector:0.8.7-pg18-bookworm
cidfile="${RUNNER_TEMP:?}/postgres.cid"
[[ ! -e $cidfile ]] || exit 1
cleanup() {
  # Docker writes the ID before starting the container. A failed or
  # interrupted start can leave an ID even when run produced no stdout.
  if [[ -s $cidfile ]]; then
    local id
    id=$(<"$cidfile")
    [[ $id =~ ^[0-9a-f]{64}$ ]] || exit 1
    timeout -k 1 8 docker rm -f "$id" >/dev/null || {
      echo "Could not remove $suite PostgreSQL container $id" >&2
      exit 1
    }
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

case "$suite" in
  web-[123])
    # Identity compares inet_server_addr() and inet_server_port() to the URL.
    # Keep a claim in pr.sh's shared scratch directory across the gap between
    # releasing the socket and Docker binding it. pr.sh removes all claims.
    port=$(python3 - "$RUNNER_TEMP/.." <<'PY'
import errno, os, random, socket, sys

# WSL's bind(..., 0) can select ports excluded by Windows. Stay below
# both default dynamic ranges and check each candidate on loopback.
for port in random.sample(range(20000, 30000), 16):
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
        except OSError as error:
            if error.errno == errno.EADDRINUSE:
                continue
            raise
        try:
            os.mkdir(os.path.join(sys.argv[1], f"web-port-{port}"))
        except FileExistsError:
            continue
        print(port)
        break
else:
    sys.exit("Could not claim a distinct web shard PostgreSQL port")
PY
)
    password=$(openssl rand -hex 24)
    user=postgres db=test_fastlane
    docker run --cidfile "$cidfile" --rm -d --network host -e POSTGRES_PASSWORD="$password" \
      -e POSTGRES_DB="$db" "$pg18" postgres -h 127.0.0.1 -p "$port" >/dev/null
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
    docker run --cidfile "$cidfile" --rm -d -p 127.0.0.1::5432 -e POSTGRES_USER="$user" \
      -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB="$db" "$image" >/dev/null
    ;;
  *) exit 2 ;;
esac

container=$(<"$cidfile")
[[ $container =~ ^[0-9a-f]{64}$ ]]
# The temporary initdb server only listens on a Unix socket. Even after TCP
# is ready inside Docker, Desktop may still be setting up host forwarding.
deadline=$((SECONDS + 60))
startup() {
  local remaining=$((deadline - SECONDS))
  if (( remaining <= 0 )); then return 124; fi
  timeout -k 1 "$remaining" "$@"
}
until startup docker exec "$container" pg_isready -q -h 127.0.0.1 -p "$port" -U "$user" -d "$db"; do
  status=$?
  if (( status == 124 || SECONDS >= deadline )); then
    echo "PostgreSQL did not become ready inside the $suite container" >&2
    exit 1
  fi
  # pg_isready reports rejecting (1) or no response (2) during startup.
  if (( status != 1 && status != 2 )); then exit "$status"; fi
  sleep 1
done
sql=(docker exec "$container" psql -X -v ON_ERROR_STOP=1 -p "$port" -U "$user" -d "$db")
started=$(startup "${sql[@]}" -Atc 'SELECT extract(epoch FROM pg_postmaster_start_time())')
if [[ $suite != web-* ]]; then
  mapping=$(startup docker port "$container" 5432/tcp)
  [[ "$mapping" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
  port=${BASH_REMATCH[1]}
fi
base="postgres://$user:$password@127.0.0.1:$port"
# Share the startup budget. Only retry a refused connection, never a failed
# identity check, authentication failure or test.
host_timeout() {
  echo "Cannot reach $suite PostgreSQL on 127.0.0.1:$port from the host" >&2
  if [[ $suite == web-* ]]; then echo 'Check Docker host networking.' >&2; fi
  exit 1
}
remaining=$((deadline - SECONDS))
if (( remaining <= 0 )); then host_timeout; fi
(cd apps/web && DATABASE_URL="$base/$db" timeout "$remaining" node --input-type=module - "$started" <<'JS'
import postgres from "postgres";
import { strictEqual } from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";
while (true) {
  const sql = postgres(process.env.DATABASE_URL, { connect_timeout: 5 });
  try {
    const [row] = await sql`SELECT extract(epoch FROM pg_postmaster_start_time())::text AS started`;
    strictEqual(row.started, process.argv[2], "Expected the owned PostgreSQL server");
    break;
  } catch (error) {
    if (error.code !== "ECONNREFUSED") throw error;
  } finally {
    await sql.end();
  }
  await sleep(1000);
}
JS
) || {
  status=$?
  if (( status == 124 )); then host_timeout; fi
  exit "$status"
}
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
