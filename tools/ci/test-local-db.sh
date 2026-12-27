#!/usr/bin/env bash
# Exercise the real local-db wrapper without Docker, pnpm or a listening server.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture"/{bin,tools/ci,apps/web/node_modules/postgres,web-2,web-port-50101}
cp tools/ci/local-db.sh "$fixture/tools/ci/"
cd "$fixture"
export PATH="$fixture/bin:$PATH" RUNNER_TEMP="$fixture/web-2"

# A sibling already claimed the first ephemeral port but has yet to bind it.
cat > socket.py <<'PY'
ports = iter([50101, 50103])
class socket:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def bind(self, address): assert address == ("127.0.0.1", 0)
    def getsockname(self): return "127.0.0.1", next(ports)
PY
cat > bin/docker <<'DOCKER'
#!/usr/bin/env bash
set -eu
case "$1" in
  run)
    [[ "$*" == *" --network host "* && "$*" == *" -h 127.0.0.1 -p 50103" ]]
    [[ -d web-port-50103 ]]
    echo owned ;;
  exec)
    [[ $2 == owned ]]
    case "$3 ${!#}" in
      "pg_isready test_fastlane") echo ready >> events ;;
      "psql SELECT extract(epoch FROM pg_postmaster_start_time())") echo 42.123456 ;;
      "psql CREATE EXTENSION"*) echo extensions >> events ;;
      *) exit 1 ;;
    esac ;;
  rm) [[ "$*" == "rm -f owned" ]]; echo cleanup >> events ;;
  *) exit 1 ;;
esac
DOCKER
cat > apps/web/node_modules/postgres/index.js <<'JS'
const { appendFileSync } = require("node:fs");
const assert = require("node:assert/strict");
let attempts = 0;
module.exports = (url, options) => {
  assert.equal(new URL(url).host, "127.0.0.1:50103");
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
[[ "$*" == "web 2/3" && $TEST_DATABASE_URL_UNPOOLED == *@127.0.0.1:50103/test_fastlane ]]
[[ $DATABASE_URL == *@127.0.0.1:50103/postgres ]]
echo test >> events
CHECK
chmod +x bin/docker tools/ci/check.sh

SCENARIO=ECONNREFUSED tools/ci/local-db.sh web-2
[[ $(paste -sd ' ' events) == 'ready probe end probe end extensions test cleanup' ]]
for scenario in mismatch 28P01; do
  rmdir web-port-50103
  : > events
  if SCENARIO=$scenario tools/ci/local-db.sh web-2 >out 2>&1; then exit 1; fi
  [[ $(paste -sd ' ' events) == 'ready probe end cleanup' ]]
  if [[ $scenario == mismatch ]]; then grep -q 'Expected the owned PostgreSQL server' out; fi
done

# Simulate the shared deadline expiring during host preflight.
cat > bin/timeout <<'TIMEOUT'
#!/usr/bin/env bash
set -eu
[[ $2 == node ]]
(( $1 > 0 && $1 <= 60 ))
exit 124
TIMEOUT
chmod +x bin/timeout
rmdir web-port-50103
: > events
if tools/ci/local-db.sh web-2 >out 2>&1; then exit 1; fi
grep -q 'Check Docker host networking' out
[[ $(paste -sd ' ' events) == 'ready cleanup' ]]
echo 'PASS web port claims, host readiness, server identity and cleanup'
