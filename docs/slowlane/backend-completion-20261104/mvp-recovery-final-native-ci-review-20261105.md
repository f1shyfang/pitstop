# Independent final native/CI delta review — 2026-11-05

Verdict: **bounded source/test delta PASS; no confirmed new P1/P2. Whole-feature acceptance remains incomplete.** The original oversized-entry-insert P2 is fixed by 616eac9f; prior independent SQL optimization PASS still matches the exact current SQL hashes. Review capability was available; no account/tool usage-limit blocker occurred.

Reviewed checkout `/Users/mf/dev/fastlane-grant-recovery-20261105`, HEAD `3b046d520d1456c06b264b925507bcd759ae6f7d`, including 616e/001464 changes and the three dirty native/terminal/embedded-fixture test files identified below. No source, index, database, provider or external writes. Only this report written. Untracked owner-browser helper was deliberately excluded: its known NEEDS WORK/no-live status cannot establish product acceptance.

## Findings and evidence

No confirmed source defect in this delta. Recovery entries now insert in 250-row slices (4,500 entry bind parameters per INSERT) inside the same caller AppTx, preserving global ordinals, exact hashes and deferred atomicity. This removes both the 3,641-row driver ceiling trigger and the 10,000-row compiler spread failure from the original single insert. Empty inventories issue no entry INSERT. No partial commits or clipped occupancy were introduced.

The committed SQL shortcut is the previously independently reviewed exact implementation: only nonfinal current-protocol entry INSERT completeness events return early; header/snapshot/final entry events remain full. Immediate exact-snapshot bounds precede every backing kind. The current canonical and installer hashes match that source PASS.

001464's contract tests add genuine native negative checks: authentic-reader-derived fingerprint/first/last/all omission, constraint mode forced before acceptance, fixture-owned deferred trigger attempting a late out-of-range alternative-kind append, successful real command followed by SET CONSTRAINTS ALL IMMEDIATE and late append in the same AppTx, wrong-meter/missing-snapshot insertion, later-transaction append and archived-birth rejection. Failure checks query absence of recovery headers/entries/births/intents and unchanged sequence1, rather than accepting a thrown error alone. Production guards remain enabled. Early forcing of constraints intentionally rejects the incomplete write sequence, not an accepted partial state. No whole arbitrary-SQL writer guarantee is implied.

The dirty core native test adds a 3,641 archived-row inventory for a genuine workspace_create grant through the actual route and production reader, concurrent exact-key accepted/replayed results, different-key 409 results, single-successor count, first-recovery-on-revoked denial, and foreign-actor 404 with unchanged header count. Separate controlled-source tests pause a real command while holding its workspace fence, observe a distinct active PostgreSQL backend blocked via pg_blocking_pids, then release and assert same-key replay, different-key denial, and actual competitor route creation only after recovery. The race source is a deliberate empty custom source, so these barriers prove serialization rather than production reader fidelity; default-source fidelity is covered separately in the bulk/success flows. Pending promises and gates are released in finally and the owned random schema is dropped during suite cleanup.

The embedded Billing DDL fixture fix loads the real identity_operations CREATE TABLE from canonical0003, then exactly the two purpose column/check statements from canonical0014. It adds the now-required cross-domain schema dependency without deleting/disabling Billing guards or changing production DDL. The canonical table has the permanent operation PK used by the recovery FK. This is an appropriate repair to the historical isolated fixture, not a weakening of product validation.

The terminal delta runs the existing verified-object capture/exact-delete release journey in both legacy and recovered-grant modes. Recovered mode requires accepted recovery, binds generated allocation grant ID to that recovery receipt, checks two opening headers, competitor pointer sequence2/used1 and storage pointer sequence1, then verifies 10MiB hold -> 128 bytes used -> zero bytes after exact delete while retaining original 7 captured credit units (93 available, none reserved). This materially verifies ordinary generated-output terminal compatibility on the recovered grant.

## Precise remaining verification limits

**The new terminal test does not yet prove preservation of a pre-existing generated-output commitment across recovery.** In fixture(), recovery occurs at lines218–242, before the Billing account/job/reservation setup that follows. It proves a commitment created after recovery can capture and release through the same recovered grant. The selected plan additionally asks for already-existing original commitments to survive the intervening competitor recovery, including after grant revoke. Existing revoked-membership controls use the default legacy fixture and are not that recovered/revoked-grant case. This is an acceptance evidence gap, not a confirmed product bug.

The dirty barrier test covers recovery-vs-recovery and recovery-first-vs-competitor-create. It does not demonstrate observed owner-transfer, storage or grant-revoke barriers, nor both grant-revoke serializations. These remain separate planned gates absent additional evidence elsewhere. Current-owner browser proof remains explicitly NEEDS WORK/no-live; current-head CI and final type/lint/build gates must apply to the exact eventual committed source. The bulk regression measures 3,641 archived entries; it does not establish a measured runtime bound for every 10,000-entry active inventory or its per-active allocation birth loop.

## Verification execution and retained logs

Independently ran controlled/embedded tests under Node24.22.2, removing DATABASE_URL, DATABASE_URL_UNPOOLED and TEST_DATABASE_URL_UNPOOLED: **6 files / 37 tests passed**, including the repaired seven-case baseline-accounting suite plus the five previously reviewed Identity/route/panel/manifest/runtime suites. Native suites were not enabled or rerun by this reviewer. `git diff --check` passed at review end.

Read `/tmp/mvp-recovery-core-and-terminal-final-2-20261105.log`: retained run reports **2 files / 19 tests passed**, no skipped count, duration6.46s. Read `/tmp/mvp-recovery-ci-baseline-green2-20261105.log`: **1 file / 7 tests passed**, duration3.14s; independently reproduced the latter in the 37-test combined run. Root reports contract native2/2 PASS and bulk ~2s; those remain author/coordinator native evidence, not newly executed native outcomes by this reviewer. Minimal retained logs do not independently identify every environment or exact test byte pin; hashes below identify the source/test bytes actually reviewed.

## Reviewed working-tree SHA256

- `3909e653553cd3c724c6f37c9d82e2409fd478a94cad40468354cb806d7068a3` — `apps/web/src/modules/billing/infrastructure/pilot-repository.ts`
- `2929f062723acd51f1aed0da1bf1cd2d515bc3ae858e3866086ee95b6963b009` — `apps/web/drizzle/0022_pilot_competitor_recovery.sql`
- `405cb8c059a16baeb28e4b1789e5fdf1db92b4c69c768d00ccba7e56aaa40486` — `apps/web/src/modules/billing/infrastructure/pilot-schema.sql`
- `72f4450646ccd59179ca441455844834c2ee755d6f3374414a7cec0bbbfd2c9b` — `apps/web/src/modules/billing/application/pilot-baseline-accounting.test.ts`
- `155840ab687ad1b63fe553dd8b33dea0f784c66631056261eb0e151047e55da4` — `apps/web/src/modules/billing/infrastructure/pilot-competitor-recovery.postgres.integration.test.ts`
- `85b5e1dd2ad67c001f223bb10ca78bdc8f922b92724939939c961e878b7f4442` — `apps/web/src/modules/billing/infrastructure/pilot-competitor-recovery-contract.postgres.integration.test.ts`
- `44925cb0194f4cac95a880bfa6a54ddb885dc781198e3e4e96deb3e09125f32c` — `apps/web/src/modules/creative/infrastructure/generated-output-terminal.postgres.integration.test.ts`
