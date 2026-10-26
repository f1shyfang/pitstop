# Publishing job finish lease fence — proposed bounded package

Date: 2026-10-26. Author: GPT-6.1 Sol medium independent continuation planner. **PROPOSED: independent PLAN review and root ratification required before source GO.** This document grants no implementation, database/provider execution or production activation authority.

Requested source base: `2fda805`. Actual inspected master: `952574e7e8e7b757509e90c76be769393e1709f3`. Git comparison reports no changes between these checkpoints in Publishing source or the Identity service helper. Recheck exact base and ownership before implementation. Inspected actual `PublishingRepository.finishJob`, adjacent claim/effect methods, schema/canonical0007, Publishing technical specification and preserved next-package plan. Specification terminology does not override actual canonical column/status names.

## Confirmed defect and bounded outcome

Actual `PublishingRepository.finishJob` scopes UPDATE by repository workspace, job ID, fence and status `leased`, but has no lease-expiry predicate. It can therefore change a row after its lease expires. A fresh database-time predicate alone is insufficient if an UPDATE evaluates its predicate before blocking on an unchanged row lock.

Repair only this private repository method: first lock the exact workspace/job row, then run a subsequent mutation that repeats workspace/job/fence/status checks and requires `lease_until > clock_timestamp()`. Expired, null, missing, wrong-workspace, stale-fence and non-leased rows return false without mutation. No application timestamp or caller assertion supplies live-lease authority.

Repository method signature and boolean return contract remain unchanged. Live success still sets the requested `waiting`, `complete` or `attention` status, preserves the supplied reason including null, clears leaseUntil, and changes notBefore only when the existing optional argument is supplied. Preserve effectStartedAt, attempts, fence, identity, placement, kind and all other fields exactly. Do not add effect-marker requirements or reset an existing effect marker.

## Exact source allowlist

1. `apps/web/src/modules/publishing/infrastructure/repository.ts` — ONLY `finishJob` implementation and its immediately associated method comment.
2. NEW `apps/web/src/modules/publishing/infrastructure/job-finish-lease.test.ts` — actual repository embedded tests.
3. NEW `apps/web/src/modules/publishing/infrastructure/job-finish-lease.postgres.integration.test.ts` — guarded native contention tests.

All existing fixture files stay byte-identical. No adjacent claim/effect methods, runner, route, HTTP handler, shared Identity/context, schema/migration, financial/Billing/Creative APIs, provider adapter, transport, UI or environment configuration changes. No new dependency or generic clock helper is required. Unexpected necessary source changes return for amended ownership review; do not use broad formatting to change unrelated methods.

## Lock, transaction and caller contracts

`PublishingRepository` receives an actual caller-owned AppTx and a workspace ID; it does not establish Identity authority itself. The enclosing caller remains responsible for acquiring the real Identity workspace fence and current required-role authorization before constructing/using this repository. A workspace string or test repository constructor is not proof of authorization.

Within `finishJob`, acquire a targeted `SELECT ... FOR UPDATE` for repository workspace plus exact job ID; do not put an expiry condition on that pre-wait lock acquisition. Return false for absence. After the lock is obtained, issue the matching UPDATE with the full existing tuple predicate and fresh `clock_timestamp()` expiry check. This adds no lock class: the prior UPDATE already acquired that job row. Preserve Workspace -> exact Job order for authorized callers. Do not acquire account, placement, credential, Billing or provider-evidence locks.

Never open another transaction or commit inside this method. Keep both statements on `this.tx`, and hold the lock until the caller ends its transaction. No provider I/O occurs. A failing caller transaction rolls back an otherwise successful finish. SQL failures propagate normally; no catch converts errors into success or performs a separate repair.

Current source search finds no production callers of `finishJob` outside its own declaration. This is an independently testable repository prerequisite, not an enabled job runner or a complete result/financial settlement path. Future composition must provide its own reviewed actual Identity/job/effect authority and may not treat this boolean as a provider-success proof.

## Embedded evidence

Use PGlite and actual Drizzle `PublishingRepository` on real supplied transactions, with persisted job rows and required canonical prerequisites. Apply actual canonical fixture definitions rather than mocks of the UPDATE/lock builders. Label the embedded environment and any narrow adapter/result-shape boundary explicitly. Do not claim embedded execution proves competing-session behavior.

Required controls:

- A valid live leased job can finish into each supported target status; assert the actual persisted status, reason and null lease.
- Exercise notBefore omitted and supplied, and null/non-null reasons. Every successful case must assert the complete expected row, including unchanged effect marker, attempts, fence and identities.
- Expired and null leases return false, with a complete before/after row comparison. Wrong fence, wrong workspace, absent job and non-leased status likewise return false; include the exact persisted row in negative snapshots rather than checking only status.
- Include a live row with a preexisting effect marker: method behavior remains the same and that marker is preserved. This does not authorize a resend or financial effect.
- After true from `finishJob`, deliberately fail the caller transaction and verify complete row rollback. Compare all columns, including lease and scheduling fields.
- Reject actual outbound calls, assert zero attempted calls and restore the sentinel even if tests fail. Tests must not inject affirmative financial/provider authority.

Existing tests remain regression run targets only; do not edit them or replace an unrelated fixture with this package's controls.

## Native evidence and guards

Proposed target, not reserved/created: `slowlane_test_publishing_finish_lease_20261026`. Root alone confirms absence, creates/reserves the fresh empty local database, records its identity and issues a later execution grant. No native execution follows from this plan.

Use literal client127.0.0.1 with explicit port55432, exact target name and role/owner `slowlane_test`, explicit dedicated opt-in and positive expected OID. Accept no URL query/fragment override or application DATABASE_URL fallback. Verify current/session role, database name/OID/owner and PostgreSQL18.6/server version180006 before DDL. Compare independently root-attested raw server/NAT address/port exactly; do not assume the observed server endpoint equals the client endpoint or use attestation fields as connection selectors.

Hash-pin actual canonical0000–0007 before applying fixture definitions. Preserve defaults, checks and FKs, including deferred owner-membership and Publishing credential relationships. Only explicitly reviewed schema-qualifier adaptation into a unique owned schema is allowed, documented with original hashes and exact transformation; never claim executed bytes identical when qualification changed. No arbitrary DDL rewrite, constraint weakening, schema0013 or provider setup. Seed actual canonical dependency rows needed for jobs; additional required schema/source changes return to root.

Use actual postgres-js Drizzle AppTx and genuine synthetic `publishing.jobs.run` capability through existing Identity `withServiceWorkspaceMutation(..., "owner", ...)`. Route only the test's shared database access to its explicitly constructed target; do not change application environment DB configuration or replace the AppTx with a query-only facade. Only authentication/test data may be synthetic; do not stub the Identity authorization decision.

The decisive native test must:

1. Seed a currently live leased job and capture its full row, exact fence and database time.
2. On an independent connection, lock that exact job row with `SELECT ... FOR UPDATE` and retain it without updating any value.
3. Invoke actual `finishJob` in its genuine owner-fenced transaction while the lease remains live. Observe actual waiting and verify waiter PID, blocker PID through `pg_blocking_pids`, target database and expected job query. Do not substitute a mocked application clock or a sleep-only assertion.
4. Independently query the owned-schema row until PostgreSQL `clock_timestamp()` proves lease expiry, within a bounded deadline. Ensure the transaction began while live and expiry actually crossed during the observed wait.
5. Release the blocker without changing the row. The pending method must return false; the complete row must match the original snapshot, with no status/reason/notBefore/lease/effect-marker/fence/attempt changes.

Also run native live-success and caller-rollback controls. An optional repeated negative after fresh repository/transaction construction may confirm no cached authority. Use deterministic promise barriers with finally release, finite polling/query/lock/connection deadlines and no dangling in-flight rejection. Proposed caps are connect10seconds, lock5seconds, statement15seconds, each control30seconds and cleanup20seconds; root may reduce them. A control's test/hook limits must exceed its bounded cleanup allowance rather than abandoning cleanup mid-hook.

Reject non-target socket/provider traffic and assert no HTTP/provider calls. Restore exact prior synthetic service token/scope presence and values, database test binding and sentinels in finally. Attempt closure of every owned connection and cleanup of only the generated schema even if one cleanup step fails; report collected errors. Do not claim cleanup on an unacknowledged result. An uncertain target remains preserved/HOLD for root inspection.

## Remaining gates and sequence

`claimJob` and `markJobEffectStarted` retain their existing caller-clock contracts; OAuth lease families and other repository mutation/runner fencing remain open. This narrow repair neither ratifies those clocks nor grants new lease-recovery, scheduling, publication, provider, account or financial authority. Default runner/HTTP activation and all customer/provider acceptance remain separate.

Independent Sol PLAN PASS and root ratification precede isolated Luna high ownership of these three files. Independent exact-source review precedes root-scheduled embedded/native/typecheck and existing regression runs. Record source/dependency pins, actual executed/pass/fail/skip counts and logs. Authoring native tests or observing a skip is not competing-session evidence.

This planning action writes only this new document. No source implementation, tests, database/provider/network operations, target or grant creation occurred.
