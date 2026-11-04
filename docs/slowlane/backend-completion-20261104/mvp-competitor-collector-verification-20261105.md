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

The first native run before the source change had the injected unsupported-result case **resolve successfully** with a committed opening meter showing `state=verified`, `used=0`, `held=0` for the empty test workspace. That reproduced the false-empty defect through the issued central-runner permit. The other failure in that run was a test assertion using camelCase instead of the persisted snake_case provenance field and was corrected.

After the fail-closed fix, the focused native test command passed **1 file / 3 tests, no skips**. After adding exact 200/201 source-page boundary probes and correcting the test typing, it passed again.

## Commands and results

- From `apps/web`: `PILOT_COMPETITOR_CAPACITY_TEST_DATABASE_URL='postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105' ./node_modules/.bin/vitest run src/modules/intelligence/infrastructure/pilot-capacity-evidence.test.ts` — **passed, 1 file / 3 tests, no skips**, final run 11.09s.
- From `apps/web`: `../../node_modules/.bin/biome check src/modules/intelligence/infrastructure/pilot-capacity-evidence.test.ts src/modules/intelligence/infrastructure/pilot-capacity-source.json` — **passed**.
- From `apps/web`: `./node_modules/.bin/tsc --noEmit --pretty false` — **passed**.
- From `apps/web`: `git diff --check` over the three owned paths — **passed**.
- `shasum -a 256` of collector source — **matches manifest** (`f89ecb0c3008a26c3b2bb32e9f268f31aa63d485e12a54d71b648f1cf3d0a453`).

The native test used only the assigned loopback DB `test_identitycanonical_20261105` (OID `126576`, role `backend_test`) and a test-owned schema. Full journal migrations were applied into that schema after rewriting public qualifiers and omitting already-installed extension DDL. The owned schema was dropped by test cleanup. No public DDL, database drop, provider call, or external write occurred.
