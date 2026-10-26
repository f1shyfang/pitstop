# Native Brand route fixture source review

Verdict: **SOURCE PASS** for the exact single-file freeze below. Independent reviewer: `/root/review_reconciliation`, gpt-6.1-sol, medium. Review date: 2026-10-26. This supplements the earlier receipt and integration source reviews; it does not confer native PostgreSQL, provider, browser, or release acceptance.

| Path | SHA-256 |
| --- | --- |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `b29da14766abf1574da4036ea599e3c655f40d85989a7eed0ca5a43a4fc811f0` |

The fixture applies canonical migrations 0000, 0001, 0002, 0003, 0005, 0006, and 0013. It preserves their constraints and rebinds explicit `"public".` references into the randomly named isolated schema. Workspace owners and memberships are inserted together in a transaction, satisfying Identity's deferred owner-membership constraint. Refresh scheduler configuration and service capability use the actual runtime contract and restore the prior environment. No production source or migration changed in this slice.

All eleven route cases were inspected. The tests retain real Identity authorization, supplied AppTx, foreign and revoked media rejection, mutation-origin checks, worker capability authentication, original receipt replay and mismatch behavior, audit rollback, rate-limit cleanup, and system audit assertions. The final worker case terminalizes earlier fixture candidates in its isolated schema with revision/token/lease fencing, then enqueues its own localhost target and uses the real global candidate discovery and worker implementation.

## Findings resolved before approval

1. The initial freeze applied Identity's public-qualified foreign keys without rebinding them to the fixture schema. They would target unrelated public tables or fail when absent. The final loader rebinds the schema qualifier while retaining every constraint.
2. Both ready demo fixtures lacked dimensions required by the real Creative ready validator. They now contain positive 1920×1080 dimensions.
3. After audio confirmation committed revision 5, the revoked-audio case attempted revision 4 and asserted revision 4. It now attempts the current revision 5 and verifies the failed confirmation leaves revision 5 intact, retaining the 404 readiness assertion.
4. An earlier admission case left an eligible queued job, which the final globally scoped worker would claim first. Explicit isolated-fixture cleanup now prevents that interference and unintended external URL processing.
5. The admission replay case expected one total receipt despite its preceding profile mutation. It now asserts two total receipts and exactly one `refresh.create` receipt, retaining unchanged queued-audit checks.

## Independent validation and limits

- Direct `./node_modules/.bin/tsc --noEmit` from `apps/web`: passed against the final source bytes.
- A reviewer-run PGlite check applied all seven fixture migrations in an isolated schema using the exact namespace rebinding, inserted a valid user/owner/membership, and queried the catalog: zero foreign-key targets outside that schema. This validates the fixture's canonical dependency and namespace setup; it does not execute the native route suite.
- Focused `brand-route.integration.test.ts`: eleven tests skipped because `TEST_DATABASE_URL` is absent locally. No local native route pass is claimed. Hosted native rerun remains required to establish execution acceptance.

The earlier freezes `1e7bfad6…`, `ecbe837d…`, and `ee61e6be…` were not approved while these fixture issues remained. The verdict applies only to the complete final hash above.

## Subsequent native admission race addition

Fresh independent verdict: **SOURCE PASS**, same reviewer and routing, for `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` at SHA-256 `ae500d993b02bf138e4f942dbc0f2efd0c9c0c8a2621165aeb74097c2101f03e`. This supersedes the file hash above for the current slice while preserving the earlier findings history. No production implementation changed.

The added case invokes the actual refresh POST twice while a separate PostgreSQL connection holds the authorized workspace row lock. Before releasing that lock, it polls actual `pg_stat_activity` and `pg_blocking_pids` and requires at least two distinct waiting backend PIDs connected transitively to the independent locker PID. This proves database overlap when the native test runs, including a second waiter queued behind the first application's lock; `Promise.all` alone is not the overlap assertion. The application pool allows five connections. Each observation window is bounded to three seconds, the locker rolls back in `finally` on observation errors, pending route requests are settled after release, and the separate connection closes in the outer `finally`.

For matching keys, both responses must be 200, exactly one must be a replay, both must return the same job ID, and database counts must be exactly one job, one refresh receipt, and one queued audit. For distinct keys, statuses must be 200/409 and the conflict must reference the created job through `existingJobId`; the same exact counts apply. The additional saved-receipt check dismisses the active job, inserts nine failed records to reach ten rolling-window events, then requires a successful original-key replay with unchanged job/refresh-receipt/queued-audit counts. This checks replay precedence after active admission and rolling capacity have changed.

The new fixtures remain inside the isolated schema and run no website extraction. The final worker case's existing fenced cleanup also clears the newly queued fixture candidate before exercising its localhost target. Existing authorization and audit assertions remain intact. Initial single-waiter freeze `d3080791…` was not approved; the approved hash requires two transitive waiters and includes the throttle replay assertions.

Independent validation against this hash: direct TypeScript check passed; focused native route file collected twelve tests and skipped all twelve because local `TEST_DATABASE_URL` is absent. The two-waiter barrier and new race assertions have therefore been inspected as source, not observed executing locally. Parent-reported hosted success for the preceding fixture revision does not establish execution of this addition. A hosted native rerun remains required.

## Refresh POST accepted-status correction

Fresh independent verdict: **SOURCE PASS**, same reviewer and routing, for this exact two-file freeze:

| Path | SHA-256 |
| --- | --- |
| `apps/web/src/app/api/brand/[workspaceId]/refresh/route.ts` | `ab212f82d9f68c8ce06d015552a0f992ff0f72fe4e18d84884d1bc5e384988dc` |
| `apps/web/src/modules/brand/presentation/brand-route.integration.test.ts` | `ac134172840d70b6205f8dec52e23536252922516759f275a99207f777948ea7` |

The authoritative technical spec section 5 explicitly requires 202 for refresh POST job ID/status, 409 for an active job, and 429 for admission limits. Implementation plan section 3.2 likewise requires 202 only after durable admission succeeds. The route now awaits the complete existing `runBrandRoute` operation and remaps only its 200 success response to 202 Accepted. The original body stream and complete headers are passed through. All other responses, including authorization/validation/dependency failures, conflicts and throttling with Retry-After, are returned unchanged. Both new admission and saved-receipt replay receive 202. Authorization, transaction, receipt, audit and cleanup logic remain inside the existing route operation.

The native fixture updates refresh POST success expectations, including matching/fresh-key races, throttled saved-receipt replay and worker setup. Unrelated successful mutations and refresh dismissal remain 200; conflict/rate/error assertions remain unchanged. The successful admission case additionally checks preserved `Cache-Control: private, no-store` and `Vary: Cookie`, matching the shared Identity response implementation. The previously approved two-backend transitive wait barrier, exact persistence counts and fenced worker fixture cleanup remain present.

Independent direct TypeScript check passed. Existing shared HTTP regression suites `http.test.ts` and `http-route.test.ts` passed five tests; these do not directly execute the new refresh status wrapper. Focused native route collection skipped all twelve tests locally because `TEST_DATABASE_URL` is absent; its new 202/header assertions were not executed locally. This is a bounded source verdict, with hosted native execution still pending for these exact bytes.
