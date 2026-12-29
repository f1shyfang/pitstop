#!/usr/bin/env bash
set -euo pipefail

# Share build inputs with build-push-action, which handles GitHub's cache and
# the separately gated manual release. A local build never tags or pushes.
file=Dockerfile.dataset-worker
platform=linux/amd64
output=type=cacheonly
if [[ ${1:-} == --github-output ]]; then
  printf 'file=%s\nplatform=%s\noutput=%s\n' "$file" "$platform" "$output" >> "$GITHUB_OUTPUT"
else
  secrets=()
  if [[ -n ${CODEX_PROXY_CERT:-} ]]; then
    secrets+=(--secret "id=proxy_ca,src=$CODEX_PROXY_CERT")
  fi
  docker buildx build --file "$file" --platform "$platform" --output "$output" --provenance=false "${secrets[@]}" .
fi
