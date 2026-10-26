# Independent implementation-plan review — round 1

Reviewer `/root/plan_review`, separate from author `/root`. Date: 26 October 2026. **NEEDS CHANGES**. Full implementation plan reviewed together with the current PRD/spec/coverage and prior final-byte closures. Planning review only: no application code, tests, migrations, provider calls or live operations executed. Model routing inherited; not independently provider-verified.

Reviewed SHA-256:

- implementation-plan.md `2ed3ef73a2ae38be100548202dfb80fbe6abd0d252d47ece7f223d9a17f792f1`
- prd.md `0a1e178c8d98543a97545644d5afa91db255e9a596516bb1eb1f1318325f9204`
- tech-spec.md `48dcd328bcf36fb4a3f966f22f292c7dee7b97b1367e9525ac55e1a770927abf`
- coverage.md `8e31e94f0d039c6ba2cd020579efd10b51a8bcc5c7188895d365f5932c1a6a5f`

Evidence independently inspected with git show: pinned Brand refresh collection/job routes, closed legacy unscoped pronunciation route, Profile client refresh state and refresh-jobs repository, domain/model.ts and context confirmation comparison; pinned Planning application relay-worker, infrastructure relay-runtime/postgres-repository/postgres-relay-store/identity-runtime; pinned Creative generation-jobs, generation-access/runtime/shared-identity/app-creative-sql. The reviewed source is unmerged evidence, not claimed current main behavior.

## PLAN-R1-1 — Medium — Refresh apply HTTP method contradicts actual source

The plan's mandatory mutation table says `PATCH refresh/[jobId] apply`; the specification likewise says existing refresh PATCH/DELETE retain actual shapes. At the pinned Brand source, `/api/brand/[workspaceId]/refresh/[jobId]/route.ts` exports **POST** for apply, GET for status and DELETE for dismiss. There is no PATCH. The plan would direct implementation/acceptance to a nonexistent mutation and its supposedly complete call-site inventory is inaccurate.

Correct both plan and specification to actual POST and record that prior spec closure did not cover the corrected bytes; obtain independent spec final-byte reclosure before final plan approval. Preserve the legacy `/api/brand/pronunciation` 404 boundary: source shows all methods deliberately closed, not an open compatibility service that needs revival.

## PLAN-R1-2 — Medium — BK6 reload recovery has no implementation slice/API discovery path

BK6 requires reload recovery of persisted refresh job status. Plan only finalizes apply and says reuse the workflow; its final trace maps BK6 to slices1/6 without an implementation/test package for discovery after reload. Actual Profile client keeps refreshJobRecord in useState, initialized null; collection `/refresh` only exports POST; existing repository can get a job by ID but has no latest/list discovery. A reloaded page cannot know the previous job ID, so running/pending/succeeded suggestions disappear from the user journey even though rows persist.

Add a concrete authenticated job discovery contract (for example a bounded latest/recent collection read or latest job summary in profile), its tenant-scoped repository method/index, load/resume polling in client with workspace-generation fencing, safe terminal/suggestion handling and actual reload tests. Clarify same-workspace concurrent refresh selection/order. Trace this addition in specification and plan; existing GET-by-known-ID alone is insufficient. Also explicitly include safe-extractor/runner failure, unavailable, selective apply/dismiss and stale/fenced regression checks in the BK6 work package.

## PLAN-R1-3 — Medium — Required consumer bindings defer exact reachable interfaces despite available source

Slice5 says owners will locate accepted job creation and pin exact files/exports during “slice0,” but no slice0 exists and current source is inspectable. The user asked for exact affected modules/interfaces. This is material because BrandKitReader requires actual Identity AppTx while current consumer wrappers expose custom SQL transactions, not AppTx.

Concrete evidence: Creative `application/generation-jobs.ts` has GenerationAccessPort.resolveAndAuthorize, GenerationRepository.saveQuote and consumeQuoteAndEnqueue; `infrastructure/generation-access.ts` currently rejects brandRef, and runtime.ts binds it. `shared-identity.ts` bindTransaction returns only unsafe/audit, hiding actual AppTx; blindly passing it to Brand is invalid. Planning `infrastructure/postgres-repository.ts` appendMessage creates planning_requests and persists only intent in input; identity-runtime.ts owns actual AppTx/toSqlConnection bridge, while relay store/worker carries persisted input to dispatch.

Replace the deferred lookup with explicit planned edits/interfaces at these actual seams (plus review/adoption pin of Planning source). Define how a server-only transaction-bound Brand adapter receives genuine AppTx before SQL wrappers hide it, how snapshot ID/payload enter the durable quote/request/job records atomically, and how current dispatch revalidation consumes the captured snapshot without re-resolving into changed text. Producer-owned bridge additions must be marked proposed, not existing exports; no casts or nested connection workaround. Include focused contract tests proving exact AppTx identity and atomic rollback at both enabled consumer admission paths. Keep outbound optional and manual-context independent.

## Other assessed areas

Ordered vertical slices, canonical legacy workspace media/new product-only refs, inherit/value/clear modes, represented-name pronunciation, adoption baseline, finalizer call-site coverage across two repositories, new locked-set producer dependency, policy gates, migration ownership, erasure gates, meaningful native/barrier/browser distinctions and rollback safety are otherwise coherent with PRD/spec. Existing implementation gaps and missing live proof remain accurately separated. No runtime completion is established by planning approval.

A full independent revised round, including all-three-document consistency and exact final hashes, is required. No zero-finding gate is established by this round.
