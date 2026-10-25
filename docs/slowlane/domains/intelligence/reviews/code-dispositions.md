# Intelligence code review dispositions

Disposition for `reviews/code-review.md` against the writer's post-review
working delta. Requested/accepted route: `gpt-6-luna`, high; backend identity is
not independently introspectable. Independent closure review is still pending.

| Finding | Disposition | Fix and regression evidence |
| --- | --- | --- |
| INT-CODE-01 P1 | Addressed in code; fresh review pending | `apps/web/src/modules/intelligence/infrastructure/drizzle-repository.ts` revalidates the persisted typed input snapshots, active target versions, workspace generation, and config fingerprint before batch writes. `claimResearchJob` cancels config-mismatched queued work. `patchCompetitor` and `archiveCompetitor` cancel referencing work and clear lease/fence. `finishResearchJob` cancels mismatches before creating a batch. `presentation/handlers.ts` and `infrastructure/worker-runtime.ts` use the same config fingerprint. The PGlite DB test claims jobs, then edits/archives targets or changes config before claim/commit; it checks cancelled/no batch and zero capture. It also checks a new config cancels a previously running semantic job and clears its lease/fence. |
| INT-CODE-02 P1 | Addressed in code; fresh review pending | `presentation/handlers.ts` checks existing idempotency receipts before new work, compares semantic active jobs before Billing reserve, and reserves only when a new job will be queued. `drizzle-repository.ts` compares workspace generation, config fingerprint and normalized typed target ID/version snapshots; stale jobs are cancelled with lease/fence cleared before replacement. `activeResearchJob` now uses the same workspace fence to mark a matching queued job older than five minutes or running job with expired lease terminal before reuse. PGlite DB regression submits two keys for the same active scope and asserts one durable job ID and one reservation; it also checks stale config replacement and both queued/running expiry cases, each with one fresh reservation. |
| INT-CODE-03 P2 | Addressed in code; fresh review pending | `drizzle-repository.ts:saveReceipt` replaces a receipt only when its prior expiry is elapsed and source associations are removed in the same transaction. `findReceipt` still returns live committed or scrubbed rows for normal digest/conflict handling. PGlite DB regression reuses expired committed and expired scrubbed keys and verifies old links are gone; live scrubbed retries remain `409`. |
| INT-CODE-04 P2 | Addressed in code; fresh review pending | `finishResearchJob` associates every inserted or reused evidence ID with every live `research.create` receipt whose metadata names that job. The association insert shares the fenced completion transaction. PGlite DB regression submits two semantic acceptance keys, commits a source, verifies both associations, redacts the source, and confirms both receipts are scrubbed and reject retries. Target reads now occur inside the new-work callback so a scrubbed receipt is checked before an archived target can produce a 404. |
| INT-CODE-05 P2 | Addressed in code; fresh review pending | `drizzle-repository.ts:radarSnapshot` selects immutable captured revisions, marks a row stale when target version or evidence head differs, and excludes archived competitors from the active Radar feed. PGlite DB regression records two revisions of one external ID in an overlapping batch, checks the earlier membership is stale, archives one target while another remains, and checks only active-target rows remain. |
| INT-CODE-06 P1 | Addressed in code; fresh review pending | `presentation/client.tsx:ConnectedRadar` refreshes generation/content at a bounded 30-second interval, polls queued/running jobs every 3 seconds for no more than 30 seconds, listens for competitor mutations, and cleans timers/listeners on workspace change or unmount. A monotonically increasing request sequence rejects older same-workspace responses; returned generations cannot go backwards. The current request failure path clears excerpts, competitor IDs and activation readiness. Client integration tests use the real `WorkspaceProvider` and mock only Clerk/HTTP: active polling to terminal, mutation-triggered refresh, late workspace-A response suppression, revoked access clears content/disables research, and an older pre-redaction same-workspace response cannot restore its excerpt. |
| INT-CODE-07 P2 | Addressed in code; fresh review pending | `presentation/handlers.ts` rejects trusted `reserve(...).billable === false` with `nonbillable_research_not_supported` before durable enqueue; the enclosing transaction rolls back. No free provider tier is guessed. `contract-requests.md` records this normalized port contract. PGlite DB regression toggles the trusted Billing test port to false and verifies the request fails with `503` and no job row is inserted. The test port records the reserve call outside SQL transaction scope; no capture/dispatch path can run because there is no queued job. |

## Additional closure delta

Root identified a plausible module-reload failure mode for the previously
reported bound-route 500: a global registration boolean could outlive the
module-local Identity audit action map. `infrastructure/runtime.ts` now calls
Identity's idempotent `registerAuditActions` every time the runtime module
initializes. `infrastructure/runtime.audit-registration.test.ts` simulates a
module reload with the legacy global flag set and verifies the new registry
accepts an Intelligence append (**1 passed**). This source finding is fixed,
but the bound-route 500 remains unconfirmed until the current route test is
rerun with its diagnostic response assertion.

## Verification scope

- Combined Intelligence database, idempotency, provider, worker lifecycle and
  client interaction suite: **19 passed / 5 files** under PGlite 18.6 before the
  final null-snapshot guard and canonical SQL move. Root owns the next heavy
  rerun after those changes.
- A prior bound Identity route suite passed 1 test, but the independent closure
  attempt on a fresh PGlite database returned 500 for the first competitor
  POST. The response body was not included in that attempt. The writer added
  the sanitized envelope to the failing assertion; root must rerun the bound
  fixture sequentially before this is considered closed.
- Next route type generation plus `tsc --noEmit` passed with a non-contacted
  placeholder `DATABASE_URL`; standalone `tsc --noEmit` also passed.
- Scoped Biome check passed with one existing warning at
  `apps/web/src/components/fastlane/brand.tsx:452` (`<img>` optimization).
- No native multi-session PostgreSQL test, live provider call, real Clerk
  browser session or successful production build is claimed. The earlier
  production build exited `137` due to process/resource termination.
- The sole production migration payload is now
  `apps/web/drizzle/0004_intelligence.sql`; root owns registration/journal and
  snapshot metadata.
