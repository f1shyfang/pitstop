#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

fast=(trust policy lint types)
# Bound concurrent installed trees and PostgreSQL servers. Keep the shard
# containing the full Identity closure scan and the Research group unpaired.
standard=("${fast[@]}" "web-1 web-2" web-3 workspace build)
native=("core creative-deletion" research "linked-draft parity" social biome web-types)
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

# Buildx opens the CA from the worker snapshot, which has a different parent.
if [[ -n ${CODEX_PROXY_CERT:-} && $CODEX_PROXY_CERT != /* ]]; then
  CODEX_PROXY_CERT="$PWD/$CODEX_PROXY_CERT"
fi

# Include uncommitted work but keep dotenv files, generated output and local
# dependencies out of the test tree. The clone supplies Git metadata for tests.
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
# Each asynchronous setsid process becomes a session leader. Job control
# must stay off so setsid does not fork and change the PID we track.
set +m
# shellcheck disable=SC2317 # Invoked by the signal trap.
interrupt() {
  trap '' INT TERM
  local pid
  local -a active
  mapfile -t active < <(jobs -pr)
  # GNU timeout starts its own process group. Cancel every group in each
  # owned session, including the database wrapper with its cleanup trap.
  for pid in "${active[@]}"; do
    pkill -TERM -s "$pid" || kill -TERM "$pid" 2>/dev/null || true
  done
  for pid in "${active[@]}"; do
    for _ in {1..100}; do
      if ! pgrep -s "$pid" >/dev/null; then break; fi
      sleep 0.1
    done
    pkill -KILL -s "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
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
    # Name the selected context explicitly. Docker derives the default
    # context from DOCKER_HOST, while other contexts store their own endpoint.
    local -a context=()
    if [[ -n ${DOCKER_CONTEXT:-} ]]; then context+=("$DOCKER_CONTEXT"); fi
    endpoint=$("${clean[@]}" "DOCKER_HOST=${DOCKER_HOST:-}" docker context inspect \
      --format '{{.Endpoints.docker.Host}}' -- "${context[@]}") || return 1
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
    job_env=()
    if [[ $job == worker ]]; then
      # Buildx needs the configured proxy to resolve the base image before any RUN step.
      for proxy_var in HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy; do
        if [[ -v $proxy_var ]]; then job_env+=("$proxy_var=${!proxy_var}"); fi
      done
      if [[ -n ${CODEX_PROXY_CERT:-} ]]; then job_env+=("CODEX_PROXY_CERT=$CODEX_PROXY_CERT"); fi
    fi
    # Even a singleton matrix job must not write into the shared source.
    isolate=0
    case $job in
      web-[123]|core|creative-deletion|research|linked-draft|parity|social) isolate=1 ;;
    esac
    "${clean[@]}" "${job_env[@]}" RUNNER_TEMP="$scratch/$job" setsid tools/ci/local-job.sh "$job" "$isolate" \
      > "$scratch/$job/log" 2>&1 &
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
