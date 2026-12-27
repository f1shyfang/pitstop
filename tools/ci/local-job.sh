#!/usr/bin/env bash
# Run inside a dedicated session with the environment prepared by pr.sh.
set -euo pipefail
check=$1
trap 'echo "${SECONDS}s" > "$RUNNER_TEMP/duration"' EXIT
if (( $2 > 1 )); then
  rsync -a --exclude=.next --exclude='*.tsbuildinfo' ./ "$RUNNER_TEMP/src/"
  cd "$RUNNER_TEMP/src"
fi

# Type generation and static builds validate the app URL even without a DB.
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:1/postgres
case "$check" in
  web-[123]|core|creative-deletion|research|linked-draft|social) cmd=(tools/ci/local-db.sh "$check") ;;
  parity) cmd=(bash apps/web/scripts/verify-schema-parity-ci.sh) ;;
  biome|web-types) cmd=(tools/ci/brand-reports.sh "${check#web-}") ;;
  worker) cmd=(tools/ci/worker.sh) ;;
  *) cmd=(tools/ci/check.sh "$check") ;;
esac
"${cmd[@]}"
