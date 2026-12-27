#!/usr/bin/env bash
set -euo pipefail

case "$1" in
  biome) pnpm --filter @repo/web exec biome check . --diagnostic-level=error --max-diagnostics=100 ;;
  types) pnpm --filter @repo/web typecheck ;;
  *) exit 2 ;;
esac
