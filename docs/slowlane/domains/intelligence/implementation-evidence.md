# Intelligence implementation evidence

Status: implementation checkpoint for independent closure review. Requested
and accepted implementation route: `gpt-6-luna`, high. Backend identity and
settings are not independently introspectable; this records the requested
route only.

## Implemented scope

- Owned migration `0004_intelligence.sql` and typed Drizzle declarations cover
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

- `pnpm exec vitest run` for Intelligence database integration, idempotency,
  provider adapters, research-worker lifecycle, and client interaction tests:
  **17 passed across 5 files**. `TEST_DATABASE_URL` was explicitly configured
  with `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`; the database test created a
  random isolated schema, used test-only Identity parent fixtures, applied
  `0004_intelligence.sql`, and dropped that schema after completion.
- The database regressions cover different-key semantic active-job dedup with
  one reservation, nonbillable rejection/no job insert, configuration-change
  replacement of a running job with cleared lease/fence, edit/archive/config
  commit fences with zero captures and no batches, changed provider content
  revision and same-batch supersession, archived-target exclusion, research
  receipt source association/redaction, expired committed and scrubbed key
  reuse, UI interactions, and workspace-switch response suppression.
- Bound route test against a separate fresh disposable PGlite database:
  **1 passed**. It applied Identity migrations `0000`–`0002` and Intelligence
  `0004`, exercised the real imported route handlers and Identity membership
  transaction with only the Clerk actor boundary mocked, verified owner write /
  member read, content-free audit, internal worker authentication and no-work
  response. It required an empty isolated DB and performed fixture cleanup.
- CLI no-work invocation through the actual package script
  `pnpm run intelligence:worker --limit 1` returned
  `{"jobsClaimed":0,"jobsFinished":0,"outboxDelivered":0,"outboxPending":0,"continuation":false}`.
- `DATABASE_URL=postgres://placeholder:placeholder@127.0.0.1:1/placeholder
  pnpm typecheck` in the isolated Identity worktree generated Next route types;
  standalone `pnpm exec tsc --noEmit` also passed. The placeholder URL was not
  contacted; the environment variable only satisfies Next type generation.
- The complete isolated web app test run passed **55 tests across 17 files**;
  6 tests were skipped because no explicit test database was configured for
  that run. The PGlite database and bound-route runs above separately enabled
  their database suites.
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
