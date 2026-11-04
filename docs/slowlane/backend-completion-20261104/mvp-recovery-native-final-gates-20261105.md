# Native recovery remaining gates — 2026-11-05

Completed only the two assigned test files in `/Users/mf/dev/fastlane-grant-recovery-20261105`; preserved the existing native coverage. No product edits, index writes, commits, pushes, external providers, browser or auth network calls.

## Added evidence

The existing bounded workspace-lock barrier case now tests owner transfer, grant revocation and storage admission both recovery-first and mutation-first. Every ordering observes an active distinct PostgreSQL backend blocked by the first transaction via `pg_blocking_pids`, before releasing its gate. Owner/revoke writers are explicitly fixture-owned SQL inside the real `requireWorkspaceInTransaction` fence (not an external operator endpoint). Storage invokes the actual quota hold command with a real media row. Recovery-first commits recovery before each mutation. Mutation-first owner transfer denies recovery with 403; mutation-first revoke denies with 503; mutation-first storage permits recovery. Header counts are respectively 2 on acceptance and 1 on denial. Every case retains storage pointer sequence1 and the storage hold is exactly12 bytes where applicable. Finally blocks release both gates, clear timers and drain pending promises. Existing same-key, different-key and competitor-write barriers remain.

The verified-object terminal test retains legacy and recovery-before-admission modes and adds `after-commit-revoked`: actual quote/approval/job/reservation/dispatch/lease is committed first; the generated output allocation is joined to its actual grant with 10MiB held and storage pointer1; competitor recovery then returns that identical grant ID; that grant is revoked; the original job executes the existing provider receipt, verified-object capture, exact version deletion proof and storage release path. Assertions preserve competitor pointer2/used1, storage pointer1, original grant/allocation linkage, 10MiB ->128 bytes ->0 storage accounting and original7 captured credit units (93 available, none reserved). Commercial fixture is explicitly labeled historical synthetic paid compatibility, not free-pilot new-admission proof.

## Validation

- Targeted: `/tmp/mvp-recovery-native-gates-target-1-20261105.log`: 2 files,4 passed,16 filtered skips,2.10s.
- Final full native run after Biome formatting: `/tmp/mvp-recovery-native-gates-full-20261105.log`: 2 files,20/20 passed,no skips,3.94s.
- App TypeScript `tsc --noEmit`: exit0, empty `/tmp/mvp-recovery-native-gates-types-2-20261105.log`. Initial root-bin tsc attempt was unavailable, exit127, preserved `/tmp/mvp-recovery-native-gates-types-20261105.log`.
- Root-bin Biome check/write: exit0, formatted both files;11 pre-existing warnings retained (nonnull assertions and an existing unused receipt variable), `/tmp/mvp-recovery-native-gates-biome-20261105.log`. No unsafe lint fixes.
- `git diff --check`: exit0.

All native execution used Node24 PATH and only explicit suite variables `PILOT_COMPETITOR_RECOVERY_TEST_DATABASE_URL` and `CREATIVE_TERMINAL_TEST_DATABASE_URL` set to `postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105`. Core suite verifies OID126576, backend_test, exact database/address/port and installed extensions. Post-run read-only psql independently returned the same database/user/OID. Post-run namespace query found no `pilot_recovery_%` or `creative_terminal_%` schemas; fixture finally cleanup dropped their exact UUID-owned schemas. No generic environment fallback, public DDL or extension creation used.

## Limits

These barriers use a deliberately empty paused recovery source to prove serialization, not production-reader fidelity (covered elsewhere in the preserved suite). Owner/revoke mutation coverage is the fenced database writer ordering, not operator-route/browser acceptance. Synthetic provider receipts and commercial baselines remain historical terminal compatibility evidence, not live provider or free-pilot admission evidence. No product-source failure was encountered. This report does not establish browser or whole-feature acceptance.

## Final test hashes

- core `0dd3f70a3ed649e28b1fb73bf94a1650fc4c1803caadbc4f50b54c0c2197e808`
- terminal `6d65ae0a17ac873b62831f986927e014f7a43f5beb75d1b60a0f8384f4b71dd8`
