#!/usr/bin/env bash
set -euo pipefail
export PATH="/home/micha/.nvm/versions/node/v25.2.1/bin:$PATH"
exec apps/web/node_modules/.bin/tsx --env-file="${LYRA_ENV_FILE:?Set LYRA_ENV_FILE to the existing authorized environment file}" apps/web/scripts/lyra-live-check.ts --step "$1" --reserved "$2"
