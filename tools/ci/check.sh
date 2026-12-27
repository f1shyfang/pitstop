#!/usr/bin/env bash
# Run from the repository root after selecting the pinned Node and pnpm.
set -euo pipefail
case "$1" in
  install)
    node --input-type=commonjs <<'JS'
const { strictEqual } = require("node:assert");
const { execFileSync } = require("node:child_process");
const { engines, packageManager } = require("./package.json");
strictEqual(process.versions.node, engines.node, "Select the Node version in package.json");
const pnpm = execFileSync("pnpm", ["--version"], { encoding: "utf8" }).trim();
strictEqual("pnpm@" + pnpm, packageManager, "Select the pnpm version in package.json");
JS
    HUSKY=0 pnpm install --frozen-lockfile
    ;;
  trust) node --test ops/database-trust.test.mjs ;;
  policy)
    python3 scripts/verify-github-project-sync.py --script-path scripts/sync-github-project.py
    for script in tools/ci/*.sh; do bash -n "$script"; done
    tools/ci/test-pr.sh
    tools/ci/test-local-db.sh
    ;;
  lint) pnpm lint ;;
  types) pnpm typecheck ;;
  web) pnpm --filter @repo/web test --shard="$2" ;;
  workspace) pnpm --filter '!@repo/web' --filter '!.' --recursive --if-present test ;;
  build) pnpm build ;;
  *) echo "Unknown check $1" >&2; exit 2 ;;
esac
