# W04 current account workflow native initial evidence

Actual main a413e2cab50e16c20556f728d0daa49d9783f949, isolated existing-account-workflow-20261211 checkout. Four existing native suites executed without source edits: **18 PASS / 20 FAIL,38 total,19.83s**. Actual supported current-chain run exposes a product trigger-routing regression; historical passing coverage must not be presented as current acceptance.

Raw persistent evidence: `/Users/mf/.codex/verification/backend-planning-20261211/w04-existing-account-native-first.log`. Exact four source hashes: `w04-existing-account-native-initial-source-hashes.json`. Preflight and post-run read-only attestation: `w04-existing-account-native-preflight.json`, `w04-existing-account-native-initial-cleanup.json`. Both attest exact owned data17/PG170012/OID620256, extensions pgcrypto1.3/vector0.8.7, no research/Creative namespaces, no other client backends. Connection closed in finally. Lease remains held pending root/B fix coordination; no concurrent root native effects.

Command from checkout apps/web:

```
PILOT_CONNECTION_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55486/test_creative_final_20261211 PILOT_CONNECTION_NATIVE_REQUIRED=true PUBLISHING_CREDENTIAL_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55486/test_creative_final_20261211 PUBLISHING_CREDENTIAL_NATIVE_REQUIRED=true NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST=/Users/mf/.codex/verification/backend-planning-20261211/allocation17.json /opt/homebrew/opt/node@24/bin/node node_modules/vitest/vitest.mjs run src/modules/publishing/infrastructure/pilot-oauth-routes.postgres.integration.test.ts src/modules/publishing/infrastructure/pilot-oauth-recovery.postgres.integration.test.ts src/modules/publishing/infrastructure/pilot-oauth-expiry-progress.postgres.integration.test.ts src/modules/publishing/infrastructure/metrics-owner-meta-oauth.postgres.integration.test.ts --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept
```

OAuth routes:5PASS/13FAIL. Recovery:7PASS/7FAIL. Historical prefix20 expiry-progress and actual current Metrics Meta owner producer suites passed (six combined cases). Controlled transports only; no external OAuth/provider/browser requests. Five-minute CI step is not the observed issue; run finished under20seconds.

Exact real cause surfaced from current Billing applyResult at pilot-publishing-connection-runtime.ts520: capacity-effect insert raises23514 `pilot effect does not match domain operation` (generic validator line32, attach/create) or `pilot capacity effect audit does not identify its exact domain transition` (line87, fail).

0026_pilot_publishing_connections.sql494–498 intentionally routes Publishing meter to its actual publishing verifier while excluding it from generic capacity validation. Later0036_pilot_planning_campaign_capacity.sql127–130 recreates generic effect trigger excluding only Planning. It loses the existing Publishing exclusion, so valid Publishing transitions also reach the generic competitor verifier (final definition0035). Its suffix/audit protocol cannot accept genuine Publishing attach/create and fail evidence. The owning Publishing verifier is still present. Do not forge audits or weaken it.

Second same-family collision:0036 lines151–156 replaces generic request-binding INSERT guard with only Planning exclusion, losing0026 lines544–552 Publishing command exclusion. It also creates unconditional generic UPDATE/DELETE change guard alongside immutable owning guards. This will need coherent routing repair after the first effect failure, not a fixture waiver. Existing generation trigger's Publishing exclusion is untouched by0036.

No prior SQL, schema, production, fixture or acceptance assertion changed by this agent. Root/B notified with seams; only additive production repair can establish current GREEN. Current38-case outcomes are not full W04/live-account acceptance.
