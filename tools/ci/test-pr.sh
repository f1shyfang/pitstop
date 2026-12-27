#!/usr/bin/env bash
# Exercise the real dispatcher with tiny, offline substitutes for the jobs.
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
repo="$fixture/repo with spaces"
mkdir -p "$repo/tools/ci" "$repo/apps/web/scripts" "$fixture/bin"
cp tools/ci/{pr,brand}.sh "$repo/tools/ci/"
cd "$repo"
git init -q
cat > tools/ci/check.sh <<'CHECK'
#!/usr/bin/env bash
set -eu
[[ "$CI" == true && ! -v BRAND_PUBLIC_EXTRACTOR_ACCEPTANCE && ! -v TEST_DATABASE_URL ]]
[[ "$DATABASE_URL" != *external* && ! -e apps/web/.env.local && -f apps/web/.env.example ]]
[[ -f new-file && ! -f removed-file && $(cat tracked) == edited ]]
echo "job $1"
[[ ! -e "fail-$1" ]]
CHECK
cp tools/ci/check.sh tools/ci/local-db.sh
cp tools/ci/check.sh tools/ci/brand-reports.sh
echo 'echo "job worker"' > tools/ci/worker.sh
echo 'echo "job parity"' > apps/web/scripts/verify-schema-parity-ci.sh
cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
case "$1" in
  context) echo unix:///tmp/test.sock ;;
  info) [[ ! -f no-docker ]] ;;
  inspect) exit 17 ;;
  *) exit 1 ;;
esac
DOCKER
chmod +x tools/ci/*.sh "$fixture/bin/docker"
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
check_jobs 'install web-2' --only web-2
if tools/ci/pr.sh --only unknown >/dev/null 2>&1; then exit 1; else test "$?" = 2; fi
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
