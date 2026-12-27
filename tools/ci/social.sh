#!/usr/bin/env bash
set -euo pipefail

psql_ci() {
  docker exec "$POSTGRES_CONTAINER" psql -X -U postgres -d social_ci -v ON_ERROR_STOP=1 -qAtc "$1"
}
test "$(psql_ci "SELECT current_setting('server_version_num')::int / 10000")" = 18
test "$(psql_ci "SELECT count(*) FROM pg_tables WHERE schemaname='public'")" = 0
DATABASE_URL_UNPOOLED="$DATABASE_URL" pnpm --filter @repo/web db:migrate
test "$(psql_ci "SELECT extversion FROM pg_extension WHERE extname='vector'")" = 0.8.7
psql_ci "SELECT 'creative_social_text_operations'::regclass, 'creative_social_permissions'::regclass"
for db in billing_test test_social_{d,e,s,i,f,z,r,r2,auth,erase,n,t,health,w,j,q,qr}; do
  psql_ci "CREATE DATABASE $db TEMPLATE template0"
done

(
cd apps/web
suite() {
  local db=$1
  shift
  export TEST_DATABASE_URL_UNPOOLED="$SOCIAL_TEST_BASE/$db"
  echo "::group::$db $1"
  # The explicit include also collects CONTROL, which lives outside the web test globs.
  node --input-type=module - "$@" <<'JS'
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { startVitest } from "vitest/node";
const files = process.argv.slice(2);
for (const file of files) assert(existsSync(file), `Missing required test: ${file}`);
const outputFile = resolve(process.env.RUNNER_TEMP, `social-${process.pid}.json`);
const v = await startVitest("test", files, {
  include: files, run: true, watch: false, maxWorkers: 1, fileParallelism: false,
  testTimeout: 60_000, hookTimeout: 60_000, silent: "passed-only",
  passWithNoTests: false, allowOnly: false, reporters: ["default", "json"], outputFile,
});
await v.close();
const r = JSON.parse(readFileSync(outputFile, "utf8"));
assert(r.success && r.numPassedTests > 0 && r.numPassedTests === r.numTotalTests);
assert.deepEqual(r.testResults.map(f => f.name).sort(), files.map(f => resolve(f)).sort());
for (const f of r.testResults) {
  assert.equal(f.status, "passed", f.name);
  // The application revision fixture registers its native test conditionally.
  assert(f.assertionResults.length > 0, `Missing cases in ${f.name}`);
  if (f.name.endsWith("/application/revisions.test.ts")) {
    assert(f.assertionResults.some(a => a.fullName.includes("projects edited slots")),
      "Required native revision and erasure test was not collected");
  }
  for (const a of f.assertionResults) assert.equal(a.status, "passed", a.fullName);
}
console.log(r.testResults.length, "files,", r.numPassedTests, "passed, zero skipped");
JS
  echo "::endgroup::"
}

s=src/modules/creative/social-posts
suite test_social_d src/lib/jobs/social-reconciliation.test.ts src/modules/creative/presentation/runner-handler.test.ts \
  src/modules/brand/{application/social-attestations,infrastructure/social-attestations.postgres,infrastructure/social-generation-evidence}.test.ts \
  "$s"/application/{commands,preparation,rag-preparation,source-authorization}.test.ts \
  "$s"/client/{social-post-api.test.ts,social-post-editor.test.tsx} \
  "$s"/domain/{context,model-identity,operations,policy,revisions}.test.ts "$s"/evaluation/score.test.ts \
  "$s"/infrastructure/{ai,dataset-generation,model-runtime,revision-repository,social-cleanup,social-receipts,source-repository}.test.ts \
  "$s"/presentation/{capabilities,commands,revision-commands}.test.ts
suite test_social_e "$s"/infrastructure/schema.postgres.test.ts
suite test_social_s "$s"/infrastructure/repositories.postgres.test.ts
suite test_social_i src/modules/identity/{infrastructure/social-access.postgres,application/social-access}.test.ts \
  src/app/api/identity/social-permissions/route.test.ts
suite test_social_f src/modules/billing/application/{consumer-contracts.pglite,social-pricing.postgres}.test.ts
TEST_DATABASE_URL="$SOCIAL_TEST_BASE/billing_test" suite test_social_z \
  src/modules/billing/{application/credit-ledger.postgres.integration,infrastructure/social-settlement}.test.ts
suite test_social_r "$s"/infrastructure/dataset-generation.postgres.test.ts
suite test_social_r2 "$s"/application/rag-preparation.postgres.test.ts
suite test_social_auth "$s"/application/{source-authorization.postgres,revisions}.test.ts
suite test_social_erase "$s"/application/lifecycle.postgres.test.ts
suite test_social_n "$s"/infrastructure/runner.postgres.test.ts
suite test_social_t "$s"/infrastructure/social-receipts.postgres.test.ts
suite test_social_health "$s"/infrastructure/readiness.test.ts
suite test_social_w "$s"/infrastructure/social-worker.test.ts
suite test_social_j src/test/social-posts/{retrieval-runtime,linkedin,social-production,pilot-disabled}.postgres.test.ts \
  "$s"/infrastructure/{runtime,social-reconciliation}.test.ts
suite test_social_j scripts/social-rollout.test.mjs
suite test_social_q src/test/social-posts/brand-only.postgres.test.ts
suite test_social_qr src/test/social-posts/rag.postgres.test.ts
(cd ../../packages/datasets-infrastructure && suite test_social_r src/{social-erasure,generation}.test.ts)
(cd ../../packages/env && suite test_social_d src/social-generation.test.ts)
)

report="$RUNNER_TEMP/runner.tap"
node --test --test-reporter=tap apps/web/scripts/{creative-runner,verify-social-runner}.test.mjs | tee "$report"
test "$(awk '/^# pass / {print $3}' "$report")" -ge 11
grep -Fx '# skipped 0' "$report"
grep -Fx '# todo 0' "$report"

pnpm lint

pnpm --filter @repo/web exec next typegen

pnpm --filter @repo/web exec tsc --noEmit --incremental false

pnpm build
