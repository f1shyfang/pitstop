# W04 existing-account capacity routing: bounded acceptance

This increment verifies the existing account workflow and repairs its demonstrated capacity-validator routing regression. It covers the retained Publishing-P01/P02 and Provisioning-E1–E6 seams: existing-account OAuth, offered candidate selection, reconnect/restore, disconnect/revoke, recovery, differentiated readiness, and the single shared five-connection allowance. It adds no provider adapter, publication action, second allowance, or new acceptance requirement. Original grouped items remain incomplete until their full retained acceptance is satisfied.

## Demonstrated defect and forward repair

Migration `0026_pilot_publishing_connections.sql` gives Publishing effects and request bindings their dedicated validators. Migration `0036_pilot_planning_campaign_capacity.sql` subsequently recreated the generic INSERT triggers with Planning exclusions alone, accidentally routing Publishing rows through the generic validators as well. Actual OAuth routes/recovery consequently fail with PostgreSQL `23514`: a legitimate `publishing.connection.attach` / `create` transition fails the generic operation-suffix check, and a failure transition reaches a generic audit-action mapping that does not include Publishing. The actual Publishing producer audit and its dedicated validator agree; changing that audit or weakening the dedicated guard would conceal the regression.

Forward migration `0048_pilot_capacity_owner_routing.sql` restores only the two lost exclusions:

- The generic effect INSERT trigger excludes `publishing.connections` while preserving every current Planning exclusion.
- The generic request-binding INSERT trigger excludes `publishing.connection.%` while preserving the current Planning exclusion.

The dedicated Publishing and Planning validators remain authoritative. The unconditional generic request-binding UPDATE/DELETE guard remains intact, including cross-domain mutation protection. No validator function, financial history, producer audit, or application OAuth implementation changes are needed.

## Evidence and exact limits

The initial actual-native run on main `a413e2cab50e16c20556f728d0daa49d9783f949` used the registered chain through prefix33 for the default fixtures: **38 cases, 18 passed and 20 failed**, 19.83 seconds. Failures were in routes/recovery; expiry-progress and OAuth→Metrics passed. The expiry-progress suite deliberately retains its explicit historical prefix20 and must not be described as a current-prefix proof. Raw log: `w04-existing-account-native-first.log` in the operator verification directory. These are genuine mounted producer failures, not an unavailable-environment skip.

The integrated rerun passed **all 38 cases**, 25.44 seconds, in `w04-existing-account-native-35-green.log`: routes18 + recovery14 + OAuth→Metrics1 use actual current prefix35; expiry-progress5 retains explicit historical prefix20. Thus 33 cases exercise prefix35 and five exercise prefix20. The native owner reports this result; the document author did not run a database. The later expanded run passed30 cases: routing2, expiry10 (historical20 andcurrent35), Advertising6 andPlanning12. After strengthening the submitted ambiguous exchange proof, the affected routing2 passed again. These overlap earlier runs and are not added into an inflated total. Actual populated34→35 preserved all243 prior table digests and34 ledger rows; see evidence/w04-routing/native-verification.md and its raw artifacts.

Portable verification ran the existing mounted setup/connections/recovery component cases and OAuth application, maintenance, expiry, cryptography, protocol, and exchange-provenance cases: **10 files / 65 passed** on the original base, then **10 files / 65 passed** on integrated HEAD `610fc2b9501db37cb63f3229d5d957e0be2e2342` (5.25 seconds). These are repeated checks of the same cases, not 130 distinct cases. The integrated run used no database or external provider. Raw logs are `/tmp/backend-w04-portable-20261211.log` and `/tmp/backend-w04-portable-integrated-20261211.log`; input manifest is `/tmp/backend-w04-integrated-source-hashes-20261211.json`.

## Required CI gate

The branded native workflow now explicitly selects five suites: new owner-routing/populated-upgrade regressions plus existing routes, recovery, expiry-progress and OAuth→Metrics. It sets both dedicated test URLs and their REQUIRED flags, exports the existing container-address attestation, and runs serially with one worker and no file parallelism. Existing exact target/extension guards remain unchanged; no production-URL fallback or silent required skip is introduced. The W04 step retains a five-minute timeout and the job retains twenty minutes pending actual hosted measurement. The integrated workflow parsed successfully with the already-locked YAML parser. Local validation does not establish hosted CI execution.

## Integration and remaining workflow boundaries

Query127 is merged into GitHub main as `5fcfd558`; erasure128 is merged as `547c5932`. GitHub main was checked directly after both merges. This checkout includes their reviewed sources. W04 portable evidence from original main33 remains historical; current native claims must identify the integrated prefix actually exercised.

This increment does not constitute full W04 acceptance. Current mounted browser navigation/reload/session coverage and authorized live OAuth app/grant/redirect prerequisites remain separately scoped; no live provider call or publication is claimed. Existing provider deferrals, PR113/122 overlaps, supplier/commercial/advanced Identity deferrals and the TikTok accounting boundary remain unchanged.

The retained Publishing account-list pagination clause also remains open for a separately chosen compatible contract. The current list returns an array consumed by existing clients and includes reconnectable disconnected history; the five-active-slot quota does not bound that history. This routing repair neither silently truncates the list nor changes its response shape. Recovery-inventory pagination is a different endpoint and does not satisfy that clause.


## Current schema verification

Actual fresh canonical CLI applied35 registered entries and repeat reported35 registered/0pending. Current243-table representable parity passed with zero semantic differences/failed statements and both negative controls detected. All35 historical prefixes passed; generated baseline record and guarded no-op generation passed. An initial record invocation used the wrong report filename and failed before reading native evidence; its raw error and corrected pass are retained. These catalog checks do not replace the native trigger behavior above. Final committed-head CI and independent artifact review remain merge gates.


## Current-prefix CI regression and repair

PR129 head `16e5e9a4` failed native CI run48769926944 because the current Research migration test still expected34 entries after0048 made35. The Research/Billing step had141 passes and this one failure. Stacked PR130 showed the same failure. A targeted native reproduction failed before changing only that test title and literal count to35; the whole protocol file then passed10 cases in3.12s. Its historical upgrade checks and deferred-relationship/catalog assertions remain intact. Independent review passed; raw CI/local failure, success and cleanup evidence is retained under evidence/w04-routing. Fresh committed-head CI is still a merge gate. The separately gated legacy schema-parity-deferred-pilot fixture with a19/fulljournal precondition was not run and is not claimed as verification here.
