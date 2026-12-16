# Registered 26 legacy and pending-work verification

These are separate, explicitly bounded native results. No live provider or
production database was used.

`legacy-main-canonical26` runs actual current application code with the real
26-entry migration chain and no manually applied candidate SQL. All 16 original
TikTok callbacks pass in one run. YouTube's full run passes 16 of 17 callbacks;
the original capacity-boundary callback returns an internal error during its
sequential setup. That unchanged callback passes alone in a fresh namespace,
including the actual 200/429 boundary. Its diagnostic only observes the expected
rate-limit error in the successful rerun; it does not establish the earlier
internal error's cause. Thus all 17 YouTube callback scopes have passed across
these qualified runs, but there is no single green YouTube batch here. All
1,306 recorded inputs remain unchanged. Bootstrap/lifecycle substitutions and
callback-body hashes are retained; business assertions and timeouts are intact.

`pending-original-canonical26` uses exact committed predecessor application
source at `a7393d6551afea0a81ac4e2d0fc6310c7c865d40` with current, byte-exact
registered migration files. The two new cases genuinely create pending V1
YouTube and V2 TikTok work under prefix 25, run the actual registered 25→26
migrator and a 26 rerun, preserve the original proof rows/hashes and prior 25
ledger rows, and continue the same original operation to one capture. Both pass
(6.84 and 8.39 seconds); all 1,241 source inputs remain unchanged. Existing
unrelated callbacks are honestly filtered. Preparation and continuation both
use predecessor code: this is genuine migration/pending-work preservation,
not a claim that current runtime code created those pre-upgrade originals.
Current-runtime compatibility has the separate callback results above.

The pending tests replace only the old candidate DDL application with the
actual registered migrator and add real ledger assertions. They do not create
a migration ledger row, retrofit proof fields, edit counters or move clocks.
Controlled legacy Creative/Identity/provider prerequisites retain the original
fixture qualification. The predecessor tree is recoverable from its Git commit;
its exact materialized input hashes, transformed tests and runner are archived.

`native-post-integration-cleanup-audit-01` independently checks all seven
allocation identity fields in the three owned native databases and finds zero
remaining research namespaces. The two canonical public databases retain 232
tables; the model allocation's public schema remains empty.

`hosted-ci-5f153e05` records fresh GitHub results at exact pushed commit
`5f153e0593009fb36d489b57f728592ae44e72eb`. All three jobs ran zero steps because
GitHub reported failed account payments or a spending limit. No account setting
or workflow rerun was changed. This is unavailable hosted execution, not a CI
pass. Local verification has its own retained evidence.

`archive-map.json` records raw and archived hashes. Large text files use
deterministic gzip with verified decoding. These results do not accept the
remaining browser, Creative, Planning, Advertising or full 112-obligation work.
