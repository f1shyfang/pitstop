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
