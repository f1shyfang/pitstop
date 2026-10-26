# Intelligence implementation evidence

Status: draft implementation checkpoint for fresh independent source review. The earlier baseline review/source closure is recorded below; this exact Billing binding and its proof schema are new and outside that review. Requested and accepted implementation route: `gpt-6-luna`, high. Backend identity and settings are not independently introspectable; this records the requested route only. No tests were run for this draft.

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
- Billing Research uses the actual approved-action quote/reserve factory in the
  caller's AppTx and a per-job worker adapter with Identity's verified service
  context and request capability. A new immutable proof row is written by the
  fenced batch commit before the active lease clears; the resolver reloads the
  proof and exact job/config/fence facts in Billing's supplied AppTx. The proof
  separates the dispatch generation from the post-batch committed generation,
  so same-transaction evidence revisions can resolve against their own batch.
  Tavily's same-response request ID and validated usage units can support the
  approved catalog action; the request ID alone never authorizes capture.
- `safeHttpUrl` strips case-insensitive credential query parameters
  before a provider observation URL is persisted, with a synthetic regression.
- Worker CLI is package-script runnable with Node's React server condition;
  `server-only` is declared directly because the CLI's production graph imports
  the shared Identity service module rather than Next's server-only shim.
  environment readiness flags alone do not enable paid provider dispatch.
  A producer-returned `billable: false` is rejected before enqueue and the
  caller transaction rolls back. No free Meta tier or price is inferred.

## Historical verification run

The results below predate the attributed root-native report in the final source
checkpoint section and are historical evidence. Commands and results from the
isolated Identity integration worktree and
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

## Current source checkpoint and remaining integration boundaries

The remote Intelligence branch baseline included source closure for
INT-CODE-01 through INT-CODE-07 at `089092772ec8228ff3976797fb5d10d0ed59c05c`.
Root's attributed native report is scoped to domain source
`04c8db7f09d8a590d14e3bbec358d55d7609ebca` plus Identity `a6cec99`,
canonical 0004, PostgreSQL 18.6, and fresh database
`slowlane_test_intelligence_04c8db7`. Root reported two files / two tests
passed (`database.integration.test.ts` and `bound-routes.integration.test.ts`),
including the first bound POST returning 201, membership transactions,
replay/body conflict, member mutation denial, audit and worker checks. This is
attributed root evidence, not a run by this writer. The prior first-POST 500
was not reproduced at that exact scope; no cause is inferred. The review
records source findings closed and that native result only at its reported
exact pins.

This draft adds a real Billing Research factory binding: request-time
reservation uses Billing's approved `intelligence.research` quote/catalog path
on the caller-supplied AppTx; worker settlement uses Billing's service Research
adapter with the already verified `intelligence.jobs.run` capability and
persisted Intelligence proof written in the fenced batch transaction before
the job clears its active lease. The proof binds operation, workspace,
initiator, job, provider, purpose, config revision, dispatch generation,
committed post-batch generation, fence token/version, batch, provider request
correlation, usage reference, and reported provider units. Billing re-resolves
them on the same transaction.
Tavily requests `include_usage: true` and exposes a billable reference only
when the same response contains a request ID and positive bounded
`usage.credits`. The request ID references the response; the meter is stored
separately. Billing's approved catalog independently sets Slowlane cost, with
no vendor-credit conversion. Meta still supplies no verified usage reference.
No live call or paid settlement is claimed. The Tavily primary protocol is
documented at https://docs.tavily.com/documentation/api-reference/endpoint/search.

The existing Billing adapter still requires a nonempty `providerRequestId`,
lease token, and UUID evidence ID before interpreting every outcome. Its
non-dispatch path therefore cannot currently accept genuine pre-dispatch proof
when no provider request or active lease exists. The Intelligence resolver
fails closed for that intent. It also requires the usage reference to equal the
provider request ID. Tavily can satisfy that constraint only when its ID is
paired with the actual `usage.credits` from that same response; future
providers with a separate usage lookup key need an adapter contract that keeps
the two values distinct. The minimal upstream proposal is a discriminated
proof: `billable` requires provider correlation, independently verified
metering facts, persisted batch, and fence; `zero_capture` needs verified
stale/cancelled persisted facts; `not_dispatched` may omit provider request ID
and lease token but must bind the reservation/job and durable pre-dispatch
state; `unknown` can never capture or release. Until Billing accepts the
pre-dispatch outcome, no proof is fabricated and ambiguous reservations remain
unknown.

Planning source inspection at root integration
`8ebb082bd36b2afc8c05270ae981445c58bdb7a9` found no Intelligence
invalidation consumer export. Planning `application/ports.ts` has audience,
account, calendar, brand, media and entitlement ports only; its
`infrastructure/identity-runtime.ts` uses IntelligenceRepository only for
audiences, with `createVerifiedSnapshot` returning null and approval
verification unavailable. No Planning repository contains evidence/insight
invalidation. The required `deliver(tx,event) -> { receiptId, appliedGeneration }`
producer is still upstream blocked. It must accept/revoke/cancel in the same
AppTx, be idempotent on event ID, and apply a monotonic generation fence before
Intelligence can acknowledge outbox delivery.

Public source discovery and ordinary CRUD remain independent of Performance
consent. Meta credentials/version/rights/country/page mappings, Tavily
credentials, provider-reported usage references, analysis synthesis and
scheduler configuration are not supplied. No provider credentials, live calls,
paid effects, tests, native DB work, or builds were run for this checkpoint.

Unrun commands for the draft snapshot:

- `pnpm exec vitest run src/modules/intelligence/infrastructure/providers/providers.test.ts`
- `pnpm exec vitest run src/modules/intelligence/infrastructure/database.integration.test.ts src/modules/intelligence/infrastructure/bound-routes.integration.test.ts`
- `pnpm --filter @repo/web typecheck`

The test runner was unavailable in the cloud execution environment. Root owns
heavy tests and native verification. The follow-up also changes canonical 0004;
root must apply it only to a fresh isolated database or use its registered
forward-migration strategy for existing databases. No existing database was
mutated. The canonical
`apps/web/drizzle/0004_intelligence.sql` payload remains the single 0004
source; root owns journal/snapshot registration.

### Terminal authorization boundary

Root's source review found that `withServiceWorkspaceMutation(..., "owner", ...)` gates worker claim, completion, failure reconciliation, and expired-job cleanup in `apps/web/src/modules/intelligence/infrastructure/worker-runtime.ts`. Identity's `tryWithServiceWorkspaceMutation` at `apps/web/src/lib/jobs/service.ts` also requires the initiating membership. A revoked or removed initiator therefore blocks terminal persistence and Billing reconciliation after dispatch. This draft does not synthesize an actor or weaken workspace authorization. The remaining contract is an Identity-owned, purpose-scoped terminal transaction that locks the workspace and verifies the persisted job, reservation, workspace, and original initiator, permits only terminal completion/reconciliation with an already validated service capability, and rejects new commands or cross-workspace access. Until that source contract exists, revoked-initiator jobs can remain unknown for operator reconciliation.
