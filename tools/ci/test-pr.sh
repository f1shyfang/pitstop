#!/usr/bin/env bash
# Exercise the real dispatcher with tiny, offline substitutes for the jobs.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
repo="$fixture/repo with spaces"
mkdir -p "$repo/tools/ci" "$repo/apps/web/scripts" "$fixture/bin"
cp tools/ci/{pr,brand,local-job,worker}.sh "$repo/tools/ci/"
cd "$repo"
git init -q
cat > tools/ci/check.sh <<'CHECK'
#!/usr/bin/env bash
set -eu
[[ "$CI" == true && ! -v BRAND_PUBLIC_EXTRACTOR_ACCEPTANCE && ! -v TEST_DATABASE_URL ]]
[[ ! -v CODEX_PROXY_CERT ]]
[[ ! -v HTTP_PROXY && ! -v HTTPS_PROXY && ! -v NO_PROXY ]]
[[ ! -v http_proxy && ! -v https_proxy && ! -v no_proxy ]]
[[ "$DATABASE_URL" != *external* && ! -e apps/web/.env.local && -f apps/web/.env.example ]]
[[ -f new-file && ! -f removed-file && $(cat tracked) == edited ]]
if [[ $1 == core && -f cancel-test ]]; then
  timeout 30s held-test
fi
if [[ $1 == web-2 && -f check-context ]]; then
  [[ $DOCKER_HOST == unix:///tmp/selected.sock && ! -v DOCKER_CONTEXT ]]
fi
case $1 in
  web-[123]|core|creative-deletion|research|linked-draft|social)
    [[ $PWD == "$RUNNER_TEMP/src" ]] ;;
esac
echo "job $1"
[[ ! -e "fail-$1" ]]
CHECK
cp tools/ci/check.sh tools/ci/local-db.sh
cp tools/ci/check.sh tools/ci/brand-reports.sh
echo 'echo "job parity"' > apps/web/scripts/verify-schema-parity-ci.sh
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
case "$1" in
  context)
    case ${!#} in
      selected) echo unix:///tmp/selected.sock ;;
      remote) echo tcp://example.invalid:2376 ;;
      default|--) echo "${DOCKER_HOST:-unix:///tmp/test.sock}" ;;
      *) exit 1 ;;
    esac ;;
  info) [[ ! -f no-docker ]] ;;
  buildx)
    [[ $2 == build && ${!#} == . ]] || exit 1
    if [[ -f check-network-proxy ]]; then
      [[ ${HTTP_PROXY-} == http://http.example.invalid:8080 &&
        ${HTTPS_PROXY-} == http://https.example.invalid:8080 &&
        ${NO_PROXY-} == localhost,127.0.0.1 ]] || exit 1
      [[ ${http_proxy-} == http://lower-http.example.invalid:8080 &&
        ${https_proxy-} == http://lower-https.example.invalid:8080 &&
        ${no_proxy-} == example.invalid,localhost ]] || exit 1
    else
      [[ ! -v HTTP_PROXY && ! -v HTTPS_PROXY && ! -v NO_PROXY ]] || exit 1
      [[ ! -v http_proxy && ! -v https_proxy && ! -v no_proxy ]] || exit 1
    fi
    if [[ -f check-proxy ]]; then
      [[ ${@: -3:1} == --secret && ${@: -2:1} == "id=proxy_ca,src=$CODEX_PROXY_CERT" ]] || exit 1
      [[ $CODEX_PROXY_CERT == /* && $CODEX_PROXY_CERT -ef "$(dirname "$0")/../cloud CA.crt" ]] || exit 1
    else
      [[ " $* " != *" --secret "* ]] || exit 1
    fi
    echo 'job worker' ;;
  inspect) exit 17 ;;
  *) exit 1 ;;
esac
DOCKER
cat > "$fixture/bin/held-test" <<'HELD'
#!/usr/bin/env bash
echo "$PPID $$ $RUNNER_TEMP" > "$(dirname "$0")/../running"
exec sleep 30
HELD
chmod +x tools/ci/*.sh "$fixture/bin/"*
unset DOCKER_HOST DOCKER_CONTEXT CODEX_PROXY_CERT
unset HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy
export PATH="$fixture/bin:$PATH"
export DATABASE_URL=postgres://external/db TEST_DATABASE_URL=postgres://external/test
export BRAND_PUBLIC_EXTRACTOR_ACCEPTANCE=true
touch removed-file tracked apps/web/.env.local apps/web/.env.example
git add -f .
git -c user.name=CI -c user.email=ci@example.invalid -c core.hooksPath=/dev/null \
  -c commit.gpgSign=false commit -qm fixture
rm removed-file
touch new-file
echo edited > tracked

check_jobs() {
  local expected=$1
  shift
  tools/ci/pr.sh "$@" > "$fixture/out"
  [[ "$(awk '/^job / {print $2}' "$fixture/out" | paste -sd ' ')" == "$expected" ]] || {
    cat "$fixture/out" >&2
    exit 1
  }
}
fast='install trust policy lint types'
standard="$fast web-1 web-2 web-3 workspace build"
native='core creative-deletion research linked-draft parity social biome types'
check_jobs "$fast" --fast
check_jobs "$standard"
check_jobs "install $native" --native
check_jobs "$standard $native worker" --all
# No third installed tree or competing fixture during the expensive scans.
grep -Fxq '== web-1 web-2' "$fixture/out"
grep -Fxq '== web-3' "$fixture/out"
grep -Fxq '== research' "$fixture/out"
grep -Fxq '== social' "$fixture/out"
touch check-network-proxy
HTTP_PROXY=http://http.example.invalid:8080 HTTPS_PROXY=http://https.example.invalid:8080 NO_PROXY=localhost,127.0.0.1 \
  http_proxy=http://lower-http.example.invalid:8080 https_proxy=http://lower-https.example.invalid:8080 no_proxy=example.invalid,localhost \
  check_jobs "$standard $native worker" --all
rm check-network-proxy
touch check-proxy
touch "$fixture/cloud CA.crt"
CODEX_PROXY_CERT="$fixture/cloud CA.crt" check_jobs 'install worker' --only worker
CODEX_PROXY_CERT='../cloud CA.crt' check_jobs 'install worker' --only worker
check_jobs 'install web-2' --only web-2
if tools/ci/pr.sh --only unknown >/dev/null 2>&1; then exit 1; else test "$?" = 2; fi
touch check-context
DOCKER_CONTEXT=selected DOCKER_HOST=unix:///tmp/other.sock check_jobs 'install web-2' --only web-2
DOCKER_CONTEXT=default DOCKER_HOST=unix:///tmp/selected.sock check_jobs 'install web-2' --only web-2
DOCKER_HOST=unix:///tmp/selected.sock check_jobs 'install web-2' --only web-2
if DOCKER_CONTEXT=default DOCKER_HOST=tcp://example.invalid:2376 tools/ci/pr.sh --only web-2 > "$fixture/out" 2>&1; then exit 1; fi
grep -q '^BLOCKED web-2 ' "$fixture/out"
if DOCKER_CONTEXT=remote tools/ci/pr.sh --only web-2 > "$fixture/out" 2>&1; then exit 1; fi
grep -q '^BLOCKED web-2 ' "$fixture/out"
rm check-context

# Use a real timeout process group within the runner's isolated job.
touch cancel-test
tools/ci/pr.sh --only core > "$fixture/out" 2>&1 &
runner=$!
for _ in {1..100}; do
  if [[ -s $fixture/running ]]; then break; fi
  sleep 0.1
done
kill -TERM "$runner"
if wait "$runner"; then exit 1; else test "$?" = 130; fi
read -r timer child scratch < "$fixture/running"
[[ ! -d $scratch ]]
for pid in "$timer" "$child"; do
  if kill -0 "$pid" 2>/dev/null; then
    echo "Timed job process $pid survived cancellation" >&2
    exit 1
  fi
done
rm cancel-test

touch fail-web-2
if tools/ci/pr.sh > "$fixture/out" 2>&1; then exit 1; fi
grep -Eq '^FAIL web-2 \([0-9]+s\).*--only web-2$' "$fixture/out"
grep -q '^PASS web-3 ' "$fixture/out"
touch fail-lint no-docker
if tools/ci/pr.sh > "$fixture/out" 2>&1; then exit 1; fi
grep -q '^FAIL lint .*--only lint$' "$fixture/out"
grep -q '^BLOCKED web-1 ' "$fixture/out"
grep -q '^PASS build ' "$fixture/out"
touch fail-install
if tools/ci/pr.sh --fast > "$fixture/out" 2>&1; then exit 1; fi
grep -q '^FAIL install ' "$fixture/out"
if grep -q '^job trust' "$fixture/out"; then exit 1; fi
# The next Actions step runs in a fresh shell. Stop at the fake Docker
# inspection and verify that even failure reports get the disposable URL.
if GITHUB_ENV="$fixture/actions-env" POSTGRES_PORT=45678 POSTGRES_CONTAINER_ID=fake \
    tools/ci/brand.sh core; then
  exit 1
else
  test "$?" = 17
fi
grep -Fxq 'DATABASE_URL=postgres://brand_kit_ci:brand_kit_ci_password@127.0.0.1:45678/brand_kit_ci' "$fixture/actions-env"
echo 'PASS local CI modes, snapshot isolation, failures and reruns'
