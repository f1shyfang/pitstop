# W04 account workflow native verification — 2026-12-11

Current native verification closes the reproduced trigger-routing regression within the tested boundary. Existing account suites passed after additive0048, new strict routing/upgrade tests passed, and unchanged Planning/Advertising owner regressions passed. No production or migration edits by this agent.

All evidence below is in `/Users/mf/.codex/verification/backend-planning-20261211/`. Exact source hashes for five Publishing suites, shared Planning/Advertising regressions and0048 are in `w04-existing-account-native-final-source-hashes.json`. Our only final source changes are NEW Publishing `pilot-capacity-trigger-routing.postgres.integration.test.ts` and two-line `pilot-oauth-expiry-progress.postgres.integration.test.ts` parameterization over registered20/current. Current checkout base610fc2b9501db37cb63f3229d5d957e0be2e2342; root owns schema/CI/docs, other production unchanged by us.

## Actual execution evidence

| Suite | Executed prefix and outcome |
| --- | --- |
| pilot-oauth-routes | actual35,18PASS |
| pilot-oauth-recovery | actual35,14PASS |
| metrics-owner-meta-oauth | actual35,1PASS |
| pilot-oauth-expiry-progress | registered20,5PASS; separate actual35,5PASS; same assertions |
| pilot-capacity-trigger-routing | actual35 negative/positive owner-routing; genuine20→34→35 populated upgrade;2PASS |
| Advertising pilot-campaign-capacity | actual35,6PASS unchanged owner cases |
| Planning campaign-lifecycle | actual35,12PASS unchanged owner cases |

`w04-existing-account-native-35-green.log`: original four suites38PASS/25.44s (includes only the historical20 expiry variant at that point). `w04-routing-expanded-native-first.log`: routing2 + expiry10 + Advertising6 + Planning12 =30PASS/44.33s. Final strengthened affected two-case file passed in `w04-routing-native-final-green.log`,2PASS/4.13s after real actor typing and submitted-ambiguity assertions. Later expiry title shortening is a two-line wrapper-only final diff, all executed assertions unchanged. Do not sum overlapping runs as distinct acceptance obligations. Full direct tsc PASS (`w04-routing-types-final.log`), scoped two-file Biome and git diff --check PASS.

Invocation uses direct Node24 `/opt/homebrew/opt/node@24/bin/node node_modules/vitest/vitest.mjs run <paths> --maxWorkers=1 --no-file-parallelism --disableConsoleIntercept` from isolated checkout apps/web. Set PILOT_CONNECTION_TEST_DATABASE_URL and PUBLISHING_CREDENTIAL_TEST_DATABASE_URL to postgresql://backend_test@127.0.0.1:55486/test_creative_final_20261211, both matching NATIVE_REQUIRED=true flags; shared regression run additionally sets PLANNING_CAMPAIGN_TEST_DATABASE_URL and ADVERTISING_CAPACITY_TEST_DATABASE_URL to the same owned URL. All use NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST=/Users/mf/.codex/verification/backend-planning-20261211/allocation17.json. New upgrade proof sets W04_EVIDENCE_DIRECTORY to the evidence directory. Controlled local Clerk transport, DB locator and provider HTTP only; actual Identity ownership, business transactions, Billing factory, vault, audits/results/effects remain real. No external provider/browser effects.

## Genuine RED and repair boundary

Original exact maina413 current33 run:18PASS/20FAIL/38,19.83s in `w04-existing-account-native-first.log`, initial source hashes preserved. The actual Billing applyResult insert failed23514 with generic validator causes `pilot effect does not match domain operation` and `pilot capacity effect audit does not identify its exact domain transition`.0036 had overwritten0026 Publishing exclusions in generic effect/binding INSERT triggers. Genuine current Publishing attach/fail transitions reached the competitor verifier in addition to their owning verifier. The initial report/source seams remain in `w04-existing-account-native-initial-report.md`.

Root0048 changes ONLY the two generic INSERT routing predicates; owning validators and unconditional UPDATE/DELETE protections remain intact. SHA25652060fbc2706ec1b94c2034765ce230c756290ca3b1e27243f62a3766617bab4. New test creates genuine default OAuth attachment, then database-side to_jsonb(original)||boundedpatch INSERT attempts mutate meter/producer/domain across Planning/Advertising. Assertions require23514 and exact owning Publishing/Planning/Advertising proof messages, avoiding incidental duplicate/FK rejection. A genuine actual Planning campaign creates a second permanent binding. Both Publishing→Planning and Planning→Publishing command UPDATE attempts require exact55000 scrub-transition rejection, with original rows unchanged.

Retained exploratory failures are explicitly fixture failures: first routing attempt encoded a native JSON parameter incorrectly before SQL (`w04-routing-native-first.log`); later extra competitor attempt lacked verified competitor inventory and returned503 (`w04-routing-native-final.log`). That unsupported exploratory addition was removed with root approval, not reclassified as a product defect. The strict ambiguous-flow assertion initially expected an explicit exchange_unknown status; actual original is exchanging under its committed fence after one controlled thrown token response (`w04-routing-native-frozen-green.log`). Final asserts actual exchanging, provider calls+1, original exchange revision/fence/expiry, no terminal result, held usage1/1. It never manufactures explicit unknown status or a terminal receipt.

## Populated34→35

`w04-populated34to35.json` records all243 prior application-table row digests/counts and34 original registered ledger identities/hash/timestamps preserved exactly,35th append and repeated no-op. Actual registered20 default producer first creates a genuine captured/used connection plus an actual submitted ambiguous in-flight original with one controlled provider call, committed exchange fence and retained hold. This avoids temporary repair of the broken34 trigger. Unmodified registered chain upgrades20→34, then snapshots actual34; exact0048 upgrades34→35 and reruns. No positive financial receipt/audit fabricated. After upgrade a new current35 attachment succeeds. Historical producer qualification is intentional; this is populated upgrade preservation, not proof broken34 could originally produce the retained attachment.

## Limits and cleanup

Retired competitor recovery native suites hardcode55484/OID126576/test_identitycanonical_20261105 and were not run or bypassed. The attempted current mounted competitor positive lacked actual verified inventory; generic competitor whole-workflow acceptance remains unclaimed. Actual current Planning and Advertising owners plus mixed-marker negative guard tests bound this routing repair. Live OAuth credentials, real account/browser/provider operation, every W04 clause and whole112 acceptance are not established by this local matrix. Root canonical35 CLI/parity/history evidence is separate from these namespace fixtures.

Final `w04-existing-account-native-final-cleanup.json` reattests exact owned data17/PG170012/databaseOID620256/rolebackend_test, pgcrypto1.3/vector0.8.7, zero research/Creative owned namespaces, zero other all-server client backends. Own connection closed in finally. Lease returned to root; server left running. No further native effects by this agent after handoff.
