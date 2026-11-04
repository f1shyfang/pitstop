# Competitor collector execution report

## Change

`pilot-capacity-evidence.ts` now rejects unknown PostgreSQL `execute` result shapes with `intelligence_pilot_source_result_invalid`, so the actual Billing opening runner rolls back rather than marking an unscanned competitor source as an empty verified inventory. `pilot-capacity-source.json` is updated to SHA-256 `f89ecb0c3008a26c3b2bb32e9f268f31aa63d485e12a54d71b648f1cf3d0a453`.

New `pilot-capacity-evidence.test.ts` covers the production collector under the central opening runner's issued permit:

- invalid source hash rejected;
- wrong stage and limit rejected;
- cloned and foreign-workspace permit objects rejected;
- exact 201 remaining source rows return page size 200 and `sourceExhausted=false`;
- exact 200 remaining source rows return page size 200 and `sourceExhausted=true`;
- 205 source rows paginate, with the other workspace excluded;
- 203 active and 2 archived records produce verified used=203 / held=0, with ordered source IDs, matching fingerprints, versions and persisted provenance;
- deliberately unsupported `execute` result shape causes a fail-closed grant rollback with no grant, opening header, or enrollment intent persisted.

## Red/green evidence

The baseline was made concrete with one genuine competitor row in the tested workspace. The test asserted that row existed immediately before the central runner call, then replaced only the competitor SELECT result with `{ unexpectedDriverResult: true }` while the runner's real permit was live.

For the red reproduction only, I temporarily restored the original `rows()` fallback (`return []`) and its original manifest SHA-256 `262f88cf4b83c8eea1b7501cf69183745fed0962a5f76357e2db9a0590e24bc0`, and changed the temporary assertion to expect one used unit. The focused native case failed with `actual source row count=1: expected '0' to be '1'` (received used total `0`). This shows a real source row was omitted and certified empty. I then restored the fail-closed behavior, manifest hash, and committed-test assertion.

With the fix restored, the same unsupported result shape rejects with `intelligence_pilot_source_result_invalid` and the transaction leaves zero grant/header/enrollment-intent rows. The final full native test file passed **1 file / 3 tests, no skips**. The other initial assertion issue (camelCase versus persisted snake_case provenance) was corrected before the final runs.

## Commands and results

- From `apps/web`: `PILOT_COMPETITOR_CAPACITY_TEST_DATABASE_URL='postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105' ./node_modules/.bin/vitest run src/modules/intelligence/infrastructure/pilot-capacity-evidence.test.ts` — **passed, 1 file / 3 tests, no skips**, final seeded-red/green run 7.18s.
- For the temporary baseline only, same environment and Vitest file with `-t 'fails closed when a central-runner-issued collector query returns an unsupported driver shape'` — **expected red, 1 failed / 2 skipped**, showing source count 1 but used count 0; the current fail-closed source and matching hash were immediately restored after the baseline run.
- From `apps/web`: `../../node_modules/.bin/biome check src/modules/intelligence/infrastructure/pilot-capacity-evidence.test.ts src/modules/intelligence/infrastructure/pilot-capacity-source.json` — **passed**.
- From `apps/web`: `./node_modules/.bin/tsc --noEmit --pretty false` — **passed**.
- From `apps/web`: `git diff --check` over the three owned paths — **passed**.
- `shasum -a 256` of collector source — **matches manifest** (`f89ecb0c3008a26c3b2bb32e9f268f31aa63d485e12a54d71b648f1cf3d0a453`).

The native test used only the assigned loopback DB `test_identitycanonical_20261105` (OID `126576`, role `backend_test`) and a test-owned schema. Full journal migrations were applied into that schema after rewriting public qualifiers and omitting already-installed extension DDL. The owned schema was dropped by test cleanup. No public DDL, database drop, provider call, or external write occurred.
