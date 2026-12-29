#!/usr/bin/env bash
# Exercise the real local-db wrapper without Docker, pnpm or a listening server.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture"/{bin,tools/ci,apps/web/node_modules/postgres,web-2,web-port-27151}
cp tools/ci/local-db.sh "$fixture/tools/ci/"
cd "$fixture"
export PATH="$fixture/bin:$PATH" RUNNER_TEMP="$fixture/web-2"

# WSL can assign Windows-excluded ports (50101, 53283) on bind to zero.
# Simulate a sibling claim, a busy listener, then a free port.
cat > random.py <<'PY'
def sample(ports, count):
    assert 20000 <= min(ports) < max(ports) < 32000
    assert 0 < count <= 16
    return [27151, 27152, 27153]
PY
cat > socket.py <<'PY'
import errno
ports = iter([27151, 27152, 27153])
class socket:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def bind(self, address):
        assert address == ("127.0.0.1", next(ports))
        if address[1] == 27152:
            raise OSError(errno.EADDRINUSE, "busy")
PY
cat > bin/openssl <<'OPENSSL'
#!/usr/bin/env bash
set -eu
[[ $# == 3 && $1 == rand && $2 == -hex && $3 == 24 ]]
printf '%048d\n' 1
OPENSSL
cat > bin/docker <<'DOCKER'
#!/usr/bin/env bash
set -eu
case "$1" in
  run)
    [[ "$*" == *" -e POSTGRES_PASSWORD=$(printf '%048d' 1) "* ]]
    [[ "$*" == *" --network host "* && "$*" == *" -h 127.0.0.1 -p 27153" ]]
    [[ -d web-port-27153 ]]
    [[ $2 == --cidfile ]]
    printf '%064d' 1 > "$3"
    if [[ ${SCENARIO:-} == interrupted ]]; then exit 143; fi ;;
  exec)
    [[ $2 == "$(printf '%064d' 1)" ]]
    case "$3 ${!#}" in
      "pg_isready test_fastlane") echo ready >> events ;;
      "psql SELECT extract(epoch FROM pg_postmaster_start_time())") echo 42.123456 ;;
      "psql CREATE EXTENSION"*) echo extensions >> events ;;
      *) exit 1 ;;
    esac ;;
  rm) [[ "$*" == "rm -f $(printf '%064d' 1)" ]]; echo cleanup >> events ;;
  *) exit 1 ;;
esac
DOCKER
cat > apps/web/node_modules/postgres/index.js <<'JS'
const { appendFileSync } = require("node:fs");
const assert = require("node:assert/strict");
let attempts = 0;
module.exports = (url, options) => {
  assert.equal(new URL(url).host, "127.0.0.1:27153");
  assert.equal(options.connect_timeout, 5);
  const sql = async ([query]) => {
    assert.match(query, /pg_postmaster_start_time\(\)/);
    appendFileSync("../../events", "probe\n");
    const code = process.env.SCENARIO;
    if (code === "mismatch") return [{ started: "99.000000" }];
    if (++attempts === 1) throw Object.assign(new Error(code), { code });
    return [{ started: "42.123456" }];
  };
  sql.end = () => appendFileSync("../../events", "end\n");
  return sql;
};
JS
cat > tools/ci/check.sh <<'CHECK'
#!/usr/bin/env bash
set -eu
[[ "$*" == "web 2/3" && $TEST_DATABASE_URL_UNPOOLED == *@127.0.0.1:27153/test_fastlane ]]
[[ $DATABASE_URL == *@127.0.0.1:27153/postgres ]]
echo test >> events
CHECK
chmod +x bin/openssl bin/docker tools/ci/check.sh

SCENARIO=ECONNREFUSED tools/ci/local-db.sh web-2
[[ $(paste -sd ' ' events) == 'ready probe end probe end extensions test cleanup' ]]
for scenario in mismatch 28P01; do
  rm "$RUNNER_TEMP/postgres.cid"
  rmdir web-port-27153
  : > events
  if SCENARIO=$scenario tools/ci/local-db.sh web-2 >out 2>&1; then exit 1; fi
  [[ $(paste -sd ' ' events) == 'ready probe end cleanup' ]]
  if [[ $scenario == mismatch ]]; then grep -q 'Expected the owned PostgreSQL server' out; fi
done

# Simulate the shared deadline expiring during host preflight.
cat > bin/timeout <<'TIMEOUT'
#!/usr/bin/env bash
set -eu
if [[ $1 == -k ]]; then
  (( $3 > 0 && $3 <= 60 ))
  if [[ $5 == exec && ${SCENARIO:-} == stalled ]]; then exit 124; fi
  shift 3
  exec "$@"
fi
[[ $2 == node ]]
(( $1 > 0 && $1 <= 60 ))
exit 124
TIMEOUT
chmod +x bin/timeout
for scenario in interrupted stalled; do
  rm "$RUNNER_TEMP/postgres.cid"
  rmdir web-port-27153
  : > events
  if SCENARIO=$scenario tools/ci/local-db.sh web-2 >out 2>&1; then exit 1; fi
  [[ $(cat events) == cleanup ]]
  if [[ $scenario == stalled ]]; then grep -q 'did not become ready inside' out; fi
done
rm "$RUNNER_TEMP/postgres.cid"
rmdir web-port-27153
: > events
if tools/ci/local-db.sh web-2 >out 2>&1; then exit 1; fi
grep -q 'Check Docker host networking' out
[[ $(paste -sd ' ' events) == 'ready cleanup' ]]

# Both available candidates are now claimed. Fail before starting Docker.
rm "$RUNNER_TEMP/postgres.cid"
: > events
if tools/ci/local-db.sh web-2 >out 2>&1; then exit 1; fi
grep -q 'Could not claim a distinct web shard PostgreSQL port' out
[[ ! -s events ]]
echo 'PASS web port claims, host readiness, server identity and cleanup'
