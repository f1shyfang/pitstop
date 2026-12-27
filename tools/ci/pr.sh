#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

fast=(trust policy lint types)
standard=("${fast[@]}" "web-1 web-2 web-3" workspace build)
native=("core creative-deletion research" "linked-draft parity social" biome web-types)
all=("${standard[@]}" "${native[@]}" worker)
usage() {
  echo "Usage: tools/ci/pr.sh [--fast | --native | --all | --only CHECK]"
  echo "Checks: ${all[*]}"
}

case ${1:-} in
  '') checks=("${standard[@]}") ;;
  --fast) checks=("${fast[@]}") ;;
  --native) checks=("${native[@]}") ;;
  --all) checks=("${all[@]}") ;;
  --only)
    if [[ $# != 2 || "$2" == *" "* || " ${all[*]} " != *" $2 "* ]]; then
      usage >&2
      exit 2
    fi
    checks=("$2")
    shift
    ;;
  --help|-h) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac
if (( $# > 1 )); then usage >&2; exit 2; fi

# Include uncommitted work but keep dotenv files, generated output and local
# dependencies out of the test tree. The clone supplies Git metadata for tests.
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
# Put background jobs in their own process groups so interruption reaches
# their database cleanup traps before the temporary directory disappears.
set -m
# shellcheck disable=SC2317 # Invoked by the signal trap.
interrupt() {
  trap - INT TERM
  local pid
  for pid in $(jobs -pr); do kill -TERM -- "-$pid" 2>/dev/null || true; done
  wait
  exit 130
}
trap interrupt INT TERM
git clone --quiet --shared --no-checkout . "$scratch/src"
git -C "$scratch/src" read-tree HEAD
git ls-files -z --cached --others --exclude-standard -- . ':!.husky/_/**' |
  rsync -a --from0 --files-from=- --ignore-missing-args --include='.env.example' --exclude='.env' --exclude='.env.*' \
    ./ "$scratch/src/"
cd "$scratch/src"

# Allow only tool configuration across the boundary, never app, provider or
# test opt-ins. Use a fresh shell per job so errexit remains effective.
clean=(env -i "PATH=$PATH" "HOME=$HOME" CI=true HUSKY=0
  NEXT_TELEMETRY_DISABLED=1 "DOCKER_CONFIG=${DOCKER_CONFIG:-$HOME/.docker}")
# Check Docker once, and only for modes that use it. A paused Desktop
# engine may hang forever on an unbounded request.
docker_status=unknown
require_docker() {
  if [[ $docker_status == unknown ]]; then
    docker_status=unavailable
    local endpoint
    endpoint=${DOCKER_HOST:-$("${clean[@]}" docker context inspect --format '{{.Endpoints.docker.Host}}')}
    if [[ $endpoint != unix://* ]]; then
      echo 'Local Docker socket required for disposable services' >&2
      return 1
    fi
    clean+=("DOCKER_HOST=$endpoint")
    if "${clean[@]}" timeout 15 docker info --format '{{.ServerVersion}}'; then
      docker_status=ready
    else
      echo 'Docker unavailable. Start or resume the local daemon and retry.' >&2
    fi
  fi
  [[ $docker_status == ready ]]
}

results=()
failed=0
run_check() {
  local check=$1
  local -a cmd
  case "$check" in
    web-[123]|core|creative-deletion|research|linked-draft|social) cmd=(tools/ci/local-db.sh "$check") ;;
    parity) cmd=(bash apps/web/scripts/verify-schema-parity-ci.sh) ;;
    biome|web-types) cmd=(tools/ci/brand-reports.sh "${check#web-}") ;;
    worker) cmd=(tools/ci/worker.sh) ;;
    *) cmd=(tools/ci/check.sh "$check") ;;
  esac
  # Type generation and static builds validate the app URL even without a DB.
  "${clean[@]}" RUNNER_TEMP="$scratch/$check" DATABASE_URL=postgres://postgres:postgres@127.0.0.1:1/postgres "${cmd[@]}"
}

for group in install "${checks[@]}"; do
  read -ra jobs <<< "$group"
  echo "== $group"
  case ${jobs[0]} in
    web-[123]|core|creative-deletion|research|linked-draft|social|parity|worker)
      if ! require_docker; then
        for job in "${jobs[@]}"; do
          results+=("BLOCKED $job (Docker unavailable)  ./tools/ci/pr.sh --only $job")
        done
        failed=1
        continue
      fi ;;
  esac

  # Matrix jobs get separate caches, generated output, ports and databases.
  # Buffer their logs so failures stay readable, then collect every exit code.
  pids=()
  for job in "${jobs[@]}"; do
    mkdir "$scratch/$job"
    (
      # shellcheck disable=SC2034 # Read by the EXIT trap below.
      start=$SECONDS
      # Record elapsed time here. The parent may be waiting on a slower sibling.
      trap 'echo "$((SECONDS-start))s" > "$scratch/$job/duration"' EXIT
      if (( ${#jobs[@]} > 1 )); then
        rsync -a --exclude=.next --exclude='*.tsbuildinfo' ./ "$scratch/$job/src/"
        cd "$scratch/$job/src"
      fi
      run_check "$job"
    ) > "$scratch/$job/log" 2>&1 &
    pids+=("$!")
  done
  for i in "${!jobs[@]}"; do
    job=${jobs[i]}
    if wait "${pids[i]}"; then
      results+=("PASS $job ($(<"$scratch/$job/duration"))")
    else
      failed=1
      retry="--only $job"
      if [[ $job == install ]]; then retry=--fast; fi
      elapsed=unknown
      if [[ -f $scratch/$job/duration ]]; then elapsed=$(<"$scratch/$job/duration"); fi
      results+=("FAIL $job ($elapsed)  ./tools/ci/pr.sh $retry")
    fi
    cat "$scratch/$job/log"
    echo "${results[-1]}"
    rm -rf -- "${scratch:?}/${job:?}"
  done
  if [[ $group == install && $failed == 1 ]]; then break; fi
done
printf '\n%s\n' "Local CI (${SECONDS}s)"
printf '%s\n' "${results[@]}"
exit "$failed"
