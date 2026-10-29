# Intelligence implementation evidence

Status: implementation checkpoint for independent closure review. Requested
and accepted implementation route: `gpt-6-luna`, high. Backend identity and
settings are not independently introspectable; this records the requested
route only.

## Implemented scope

- Owned payload `apps/web/drizzle/0004_intelligence.sql` and typed Drizzle declarations cover
  tenant-keyed competitor/audience records, evidence revisions, insights and
  citations, jobs, input snapshots, immutable batch memberships, idempotency
  receipts/source links, and invalidation outbox. The migration references the
  actual Identity parent tables. Root still owns migration registration,
  snapshot and journal integration.
- Authenticated Intelligence route entrypoints bind to actual Identity actor,
  owner/member transaction and audit APIs in the isolated Identity dependency
  checkpoint. CRUD, evidence correction/redaction, insight create/edit/accept/
  archive, audiences, research acceptance/status/cancel, capabilities, Radar,
  and the internal worker route have handler/repository implementations.
- Audit action definitions are registered idempotently on runtime module
  initialization through Identity's module-local registry; no cross-module
  global boolean suppresses registration after a module reload.
- Research acceptance uses metadata-only receipts and semantic active-job
  deduplication before reservation. Workers revalidate target versions,
  workspace generation and provider configuration at claim and fenced result
  commit; stale completions create no batch and cause no Billing capture.
  Competitor edits/archive cancel affected jobs. Provider response changes
  create evidence revisions and stale dependent claims; batch memberships keep
  their captured revisions.
- Meta Ad Library and Tavily have real bounded HTTP adapters with strict
  response validation, fixed origins, denied redirects, bounded response
  bytes/time and honest source-discovery outcomes. No analysis/synthesis
  success is fabricated.
- Brand competitor and Extras Radar client regions use shared Identity
  workspace APIs. The exported `AudienceClient({ notify })` is a draftable,
  atomic set editor for Planning integration. No Strategy/global app-shell
  source was edited.
- Worker CLI is package-script runnable with Node's React server condition;
  `server-only` is declared directly because the CLI's production graph imports
  the shared Identity service module rather than Next's server-only shim.
  environment readiness flags alone do not enable paid provider dispatch.
  A producer-returned `billable: false` is rejected before enqueue and the
  caller transaction rolls back. No free Meta tier or price is inferred.

## Verification run

Commands and results from the isolated Identity integration worktree and
single-session PGlite 18.6 test service:

- The latest writer PGlite run for Intelligence database integration,
  idempotency, provider adapters, research-worker lifecycle, and client tests:
  **19 passed across 5 files**. It ran before the final null-snapshot guard and
  canonical SQL payload move; it has not been rerun after those changes. Root
  owns the next heavy database run. The test uses explicit
  `TEST_DATABASE_URL`/`INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`, a random schema,
  test-only Identity parent fixtures, and removes that schema afterward.
- The database regressions cover different-key semantic active-job dedup with
  one reservation, nonbillable rejection/no job insert, configuration-change
  replacement of a running job with cleared lease/fence, edit/archive/config
  commit fences with zero captures and no batches, changed provider content
  revision and same-batch supersession, archived-target exclusion, research
  receipt source association/redaction, expired committed and scrubbed key
  reuse, UI interactions, and workspace-switch response suppression.
- A prior bound-route test passed one test on a separate fresh disposable
  PGlite database. The fresh closure attempt at the current checkpoint returned
  HTTP 500 on the first real competitor POST. Its safe response envelope was
  not captured in that attempt; the assertion now includes the envelope for
  root's next isolated rerun. Do not count a current bound-route pass until
  root's sequential reproduction succeeds. The fixture applies Identity
  `0000`–`0002` and Intelligence `0004`, requires an empty isolated database,
  and removes its workspace/user rows after completion.
- CLI no-work invocation through the actual package script
  `pnpm run intelligence:worker --limit 1` returned
  `{"jobsClaimed":0,"jobsFinished":0,"outboxDelivered":0,"outboxPending":0,"continuation":false}`.
- `DATABASE_URL=postgres://placeholder:placeholder@127.0.0.1:1/placeholder
  pnpm typecheck` in the isolated Identity worktree generated Next route types;
  standalone `pnpm exec tsc --noEmit` also passed. The placeholder URL was not
  contacted; the environment variable only satisfies Next type generation.
- The complete isolated web app test run at the prior checkpoint passed
  **55 tests across 17 files**; 6 tests were skipped without an explicit test
  database. The current Radar auth/freshness regressions were covered by the
  later focused PGlite run; the full suite has not been rerun afterward.
- After the Radar sequence/clearing changes and canonical migration move,
  non-database client/idempotency/worker unit suites passed **16 tests across
  3 files**. `pnpm exec tsc --noEmit`, scoped Intelligence Biome and
  `git diff --check` also passed on that tree.
- Audit module-reset regression passed **1 test**. It reloads the Intelligence
  runtime and the mocked Identity audit module registry while a legacy global
  flag is set, then verifies the fresh registry contains the action before
  append. This is a plausible contributor to the bound-route 500, not proof
  that the first-post failure is fixed; root must rerun the actual route.
- `pnpm exec biome check src/modules/intelligence
  src/components/fastlane/brand.tsx src/components/fastlane/extras.tsx` passed
  with one warning at the existing `brand.tsx:452` `<img>` usage. Intelligence
  files have no remaining Biome diagnostic.
- A production build attempt exited `137` during the prior checkpoint due to
  process/resource termination. It has not been repeated.

PGlite runs verify PostgreSQL syntax and transactions in one session; they do
not verify native multi-session lock races. Native PostgreSQL 16/18 initdb is
unavailable under this UID0-only sandbox setup and was not retried. The
earlier `pnpm typecheck` attempt without `DATABASE_URL` failed at Next route
type generation; the successful command above supplied a non-contacted
placeholder URL.

## Review dispositions and remaining integration boundaries

Writer dispositions for `INT-CODE-01` through `INT-CODE-07` are in
`reviews/code-dispositions.md`. Fresh independent closure review is pending;
this document does not claim review approval or full launch readiness.

- Billing has no bound Intelligence research quote/catalog or trusted lookup
  for verified Meta/Tavily billable usage references. The default production
  Billing adapter remains unavailable; no paid research dispatch is enabled.
- No production Planning same-`AppTx` invalidation consumer is registered.
  Public source discovery and ordinary CRUD do not depend on that private-claim
  consumer, but copied private claims cannot be shared until its correction,
  redaction, receipt and generation-fence contract is bound.
- Meta access eligibility/version/coverage and credentials, Meta page mappings,
  Tavily credentials, verified usage receipts and synthesis provider remain
  unconfigured. No live provider calls or results are claimed.
- Identity foundation and root migration journal/snapshot integration remain
  subject to their owning review. Native concurrent DB tests, production build,
  and real browser Clerk session tests remain unverified.
- `contract-requests.md` records the exact missing Billing and Planning
  interfaces and the current Audience API/client contract for Planning.
- Root migration validation: register the single canonical
  `apps/web/drizzle/0004_intelligence.sql` payload after Identity `0002` in the
  root-owned journal/snapshot. The implementation-plan path
  `infrastructure/migrations/0004_intelligence.sql` is historical; no duplicate
  payload or fabricated journal metadata remains. Bound-route validation needs
  a fresh empty disposable PostgreSQL database; the database integration test
  instead uses an isolated schema with test-only parent fixtures. Both require
  explicit `TEST_DATABASE_URL` and `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`;
  bound-route validation also sets `DATABASE_URL` to that same disposable
  target and `APP_ORIGIN=https://local.test`.
