#!/usr/bin/env bash
set -euo pipefail
export PATH="/home/micha/.nvm/versions/node/v25.2.1/bin:$PATH"
exec apps/web/node_modules/.bin/tsx --env-file="${LYRA_ENV_FILE:?Set LYRA_ENV_FILE to the existing authorized environment file}" apps/web/scripts/lyra-mcp-embed.ts --batch "$1" --reserved "$2"
