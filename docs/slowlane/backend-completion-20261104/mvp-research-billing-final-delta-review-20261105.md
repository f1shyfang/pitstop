# Research Billing final capability/native-test delta review — 5 November 2026

**PASS — bounded source delta and reviewed native-test evidence.** Reviewed the actual current seven-file Billing slice in `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`, base `85e9c2f5194a4673494955e1a77b43249f532c85`, against the retained independent NEEDS WORK report and frozen contract. No remaining concrete P1/P2 finding in this delta. The original report remains unchanged.

The capability gap is closed at both relevant boundaries: repository now calls assertServiceCapability immediately after the awaited final reservation-binding SELECT, and the private terminal scope calls it immediately before invoking the producer callback. There is no intervening await after the repository recheck. Existing scope lifetime/fresh-state semantics, exact tx/token/capability binding and later guarded settlement checks remain unchanged. The new controlled test pauses specifically that binding read after usage prefix locking, disables a genuine capability, then requires FORBIDDEN with no callback or producer/Billing writes. Its preserved red log shows the prior source instead resolved/invoked the callback; the repaired green test exercises the reported edge rather than merely the earlier workspace wait.

Independently reran the four controlled scope/reservation/runtime/domain-accounting files: **52/52 tests passed**, 4 files, 11:36:06 run. git diff --check passed. No native test was rerun while the owner browser lane was active.

Exact changed-delta SHA256 values verified:

- pilot-repository.ts: `0e4c72784ff383c700560fab049c83a4f28a05c3defa916b49238bef6ad007b5`
- pilot-research-scope.ts: `665286fa7f9474ed56b7c2f3ae2e06762f530ec51ea7286fabd521eecf728ece`
- pilot-research-reservation.test.ts: `766617df5ddf3a052f3f4cbd5a709da08f559b9affc337175982e281527c4ec3`
- pilot-research-scopes.postgres.integration.test.ts: `4146730df6643ba794d1857528bfebbdd1d6c01b87c65940ef27a9496f090627`

Ports, runtime factory and original scope-test hashes match the preceding review. Default composition remains unbound; no SQL/schema/journal, Intelligence admission/producer, provider or public activation changes were added.

The new native test source has an appropriately narrow resource boundary: explicit research-test URL only; exact loopback host/port/database/role with no password/query; actual data-directory/version/database-OID/address/extension attestation before DDL; fresh UUID namespace; scoped search_path and genuine Drizzle transaction objects; exact owned-schema drop with absence assertion and nested-finally connection/env cleanup. It does not use global application getDb or an arbitrary environment fallback. Its journal-driven initialization rewrites current17 SQL entries into the fixture schema and omits already-installed extensions; that is accounting fixture setup, not canonical migrator or deployment/upgrade acceptance.

Read the retained final native log: **13/13 passed, no skips**, 11:34:07. Source cases cover full-meter generic/scoped replay, foreign genuine transaction token rejection, callback rollback before/after Billing writes, same-tx quota/owner/revoke changes, revoked original capture/release/replay and actual bigint-decoding normalization, absent verifier, and three observed native workspace/grant/usage lock barriers using pg_blocking_pids before gate release. The source asserts owned namespace removal after the suite. Those results were reviewed from source/logs and not independently reproduced in this turn.

Evidence remains deliberately limited: the controlled_research_facts table and registered verifier are fixture-only accounting evidence. They do not prove real Intelligence manifest/child/delivery/final aggregate semantics, cross-family deferred admission/finality guards, content/privacy applicability, worker dispatch/reconciliation or live provider behavior. Existing canonical guards are exercised, but missing future research bidirectional SQL is not supplied by this test. Genuine complete vertical/native/COMMIT acceptance and composed AppTx threading remain Root gates; no whole-feature/MVP PASS follows.

Only safe controlled Vitest and read-only source/log/hash checks were performed. **No native/embedded database, browser, provider, Clerk, app/server/process-control, source/index/ref or external action occurred.** Only this report was written. Root retains commit/integration and complete acceptance.
