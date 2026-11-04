# Independent final native gate delta review — 2026-11-05

Verdict: **bounded test delta PASS; no confirmed P1/P2.** The newly inspected cases close the previously identified missing native evidence for pre-existing generated commitments across recovery/revoke and both owner/revoke/storage fence orderings, within the specific boundaries below. Browser/current-CI/whole-feature acceptance remains separate.

Reviewed HEAD `39de75f8ff42c481fa5e3a0129951d5a38f71ddd` plus the two finished dirty test files in `/Users/mf/dev/fastlane-grant-recovery-20261105`, and `/tmp/mvp-recovery-native-final-gates-20261105.md`. No source/index/database/provider/external writes or repeated native run; only this report written. The untracked browser helper remains excluded. `git diff --check` independently passed. Current file hashes match the worker report exactly.

## Native barrier delta

The existing workspace barrier case now iterates owner transfer, grant revocation and storage admission in recovery-first and mutation-first orderings. Recovery is invoked through the actual HTTP route with its actual Identity transaction/fence and a deliberately paused empty source. The second operation is started only after the first has entered its gated transaction. Each ordering queries active PostgreSQL sessions and observes pg_blocking_pids containing the exact holder PID before release; this is materially stronger than timer-only or Promise.all ordering.

Owner and revoke operations are **fixture-owned SQL writers inside actual requireWorkspaceInTransaction(owner) transactions**. They prove the shared database fence/visibility behavior, not production owner-transfer/revocation operator endpoints or browser flows. Owner-first transfers ownership while retaining former-owner membership, then recovery gets403; revoke-first commits revoked state then recovery gets503. Recovery-first accepts before the corresponding SQL mutation. Storage executes the actual storageQuota.hold command with an actual12-byte media row, in either order. Final assertions require a single successor only when recovery accepted (two total headers; denied cases retain one), original storage pointer sequence1 and exactly12 held bytes only for storage cases. Prior exact-key/different-key and competitor-route barriers remain.

Timers are bounded/cleared, both recovery and mutation gates are released in finally, all pending transaction promises are drained, and the mutable pilot composition plus actor state are restored. Core fixture retains exact loopback/database/role/OID checks and exact random-schema cleanup. No unrelated-schema drops are added.

## Pre-existing commitment terminal delta

The `after-commit-revoked` mode now creates the real quote, approval, job, output reservation, committed dispatch and claimed lease **before** calling recovery. It reads the actual generated-output allocation joined to its grant/storage usage and requires the original10MiB hold and pointer sequence1. Recovery must return that identical grant ID. The fixture then actually updates that grant to revoked before the existing receipt/capture/delete/release journey runs.

This closes the earlier ordering gap: the original commitment exists across recovery and revocation, rather than being admitted afterward. Recovery is performed by the actual production-composed Billing command inside an actual current-owner AppTx, not a manufactured header or allocation. The source competitor is real. Terminal service/repository calls remain actual application code; provider/output receipts are synthetic fixture evidence and do not contact live providers.

The three parameterized modes retain legacy, recovery-before-admission and original-commitment-before-recovery/revoked coverage. Assertions join the generated allocation to the accepted recovery grant, preserve competitor sequence2/used1 and storage sequence1, verify10MiB held ->128 bytes used ->zero after exact-version deletion, preserve the recovery header identity/count, and retain original7 captured credit units with93 available and none reserved. The existing immutable-object tamper rejection remains. This establishes historical synthetic commercial/credit compatibility on that original grant; it is not free-pilot new-admission or live-provider proof. The new mode executes one capture and one release; it does not itself add a new repeated-terminal-call idempotency matrix, which remains covered only to the extent of existing independent controls.

## Execution evidence and limits

Read retained `/tmp/mvp-recovery-native-gates-full-20261105.log`: **2 files /20 tests passed**, no skips displayed, duration3.94s. Worker report identifies explicit native suite variables and owned cleanup, and reports app tsc exit0, Biome formatting/check exit0 with11 inherited warnings, and no surviving owned schemas. No native rerun was necessary for this read-only delta review and those execution/environment/cleanup outcomes remain worker evidence, not newly rerun by this reviewer. The inspected cleanup code supports the ownership claim.

One report wording qualification: the terminal fixture still contains inherited `CREATE EXTENSION IF NOT EXISTS ... WITH SCHEMA public` calls and canonical migration extension statements. On the reported already-provisioned target these do not create an extension; the report's no-extension-creation outcome should not be read as absence of such DDL calls in the harness. This is not a new product defect or a reason to rerun the passing suite.

No product source was changed by this delta. This PASS does not certify the unfinished owner-browser helper, live authentication/providers, current remote CI or whole backend completion. Owner/revoke endpoint behavior remains outside these SQL-writer barrier tests.

## Exact reviewed working-tree SHA256

- `0dd3f70a3ed649e28b1fb73bf94a1650fc4c1803caadbc4f50b54c0c2197e808` — `apps/web/src/modules/billing/infrastructure/pilot-competitor-recovery.postgres.integration.test.ts`
- `6d65ae0a17ac873b62831f986927e014f7a43f5beb75d1b60a0f8384f4b71dd8` — `apps/web/src/modules/creative/infrastructure/generated-output-terminal.postgres.integration.test.ts`
