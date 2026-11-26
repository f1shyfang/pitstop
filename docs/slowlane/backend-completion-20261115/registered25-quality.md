# Registered25 integration checkpoint

All normal repository checks pass on the committed provider-aware pilot source:

- `pnpm lint`: no errors; web checked 1,283 files with 897 warnings and 50 infos.
- `pnpm typecheck`: route generation and all package/web TypeScript checks pass.
- `pnpm test`: web 2,505 passed, 676 skipped, seven todo; packages 88 passed,
  six skipped. No unhandled errors. Explicitly gated suites remain skipped.
- `pnpm build`: normal Next.js 16.4.2 production build passes on Node 24.22.1
  and pnpm 12.14.0. Configuration uses an owned local database. Generated
  `next-env.d.ts` reference changes were restored after checks.

The first whole run had 48 failures and one unhandled rejection. They came from
portable fixtures that assumed old Advertising columns, prepared single-command
PGlite migrations, PostgreSQL-shaped raw PGlite results, and old UI role/revision/
capacity contracts. Independently reviewed fixture repairs preserve canonical
SQL, real test transactions, actor/member authorization and assertion strength.
The migration adapter additionally tests applied hash/timestamp rejection and
actual DDL/ledger rollback. Both the failed and green whole logs are retained in
`verification/registered25-quality/`.

Separate actual PostgreSQL verification covers registered 25 fresh/populated
upgrade/reruns, zero current-catalog differences, all 25 immutable historical
prefixes and guarded generation with no changes. Actual registered 25 TikTok
workflows pass 16/16; unchanged original YouTube callbacks pass 17/17. A separate
genuine populated YouTube session survives 24→25 and captures its original unit
once. These scoped native runs are not inferred from skipped ordinary tests.

The real isolated Clerk/browser run passes six focused journeys and eleven
cookie-free HTTP authentication observations. Its 790 runtime/metadata/harness
inputs match before/after. Later changes are the reviewed test fixtures; product
runtime bytes remain identical. Owned Clerk fixtures, server and database are
cleaned up. Evidence is in
`docs/verification/2026-11-16-pilot-backend-browser/`.

This checkpoint does not accept all 112 obligations. Instagram remains included
unfinished implementation; its newly documented conditional public-evidence
path and credential/approval gaps are recorded in proposals. Inbox remains
gated under the user's decision. Commercial payments, supplier purchasing,
advanced Identity and separate Brand/LinkedIn outbound deferrals are unchanged.
No live provider, purchase, publication, production migration, merge or deployment
was performed. Native SQL-only behavior and omitted browser journeys retain
their separately stated verification limits.
