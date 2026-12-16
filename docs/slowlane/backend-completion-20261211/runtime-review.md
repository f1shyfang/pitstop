# Independent runtime integration review — 11 December 2026

Verdict: SOURCE PASS within the reviewed runtime integration boundary. No substantive correctness/security regression found in the current merged source delta against main2b883ab0. This is not complete runtime, native, browser, provider or whole-domain acceptance.

Role separation: reviewer authored schema resolution only, not the runtime changes reviewed here. Read-only review; no code edits, native/embedded DB, provider, browser, install or external effects. Read runtime author's /tmp/backend-planning-runtime-integration-20261211.md, independently inspected actual diff/source and independently executed pure mocked tests. Report author's reference to journal index31 is a counting typo: current canonical added entry is idx30 (31st entry).

## What was checked

- Intelligence worker retains current-main runPilotSourceResearchBatch before legacy work, its actual counts/continuation and maxJobs residual discovery budget. New private coordinator injection is stable narrowed optional value. Default production entry points have no coordinator injection; legacy Billing/privacy factories remain null. No generic fallback bypasses current Pilot accounting or permits old-protocol execution to stand in for actual Pilot work. Current main public-source runtime/admission/composition is retained.
- Intelligence handlers retain guardMutation, actor and member/owner transaction authority via authenticated. Opportunity mutation requires owner, strict validated body and original idempotency receipt flow; source IDs are recorded for redaction-aware replay. Reads recalculate available status; default opportunity readiness is absent, so creation/revalidation/resolution fails closed. GET does not substitute fake producer readiness. Existing Pilot owner and source handlers stay unchanged.
- Planning HTTP requires planning.approve for research POST, dispatch reacquires real actor/current workspace owner for mutation, and campaign/audience mutations acquire Intelligence prefix before Planning receipts/rows. Actual change service rechecks workspace membership, CAS/version and audience match, holds caller AppTx, assigns monotonic epoch and retains original lineage/history. Replay returns current calculated availability and rejects changed-body key reuse. No resolver means link is unavailable; detach remains an explicit owner mutation. Audience A→B→A stales the old use and does not revive it.
- Review submission/replay/approval reacquires prefix/current research, records a server-issued same-AppTx draft into immutable brief binding and verifies exact epoch/selected-use version. Historical no-link briefs receive explicit markers from migration, preventing attach→detach from reviving prior approval. Ordinary no-link campaign review remains possible without research resolver. Existing Brand snapshot/account/current audience verification remains in place.
- Publishing scheduling resolves research under prefix before Planning approval/reference checks. It verifies persisted brief binding through the updated actual review reference adapter. Default unresolved linked research fails closed. Main's hasPilotPostGrant path, lazy createBillingConsumerRuntime call, Pilot admission/release, review and media/provider composition are retained; stale eager Billing singleton was not introduced. No supplier/commercial dependency reappears in actual Pilot path.
- Invalidation coordinator requires genuine intelligence.jobs.run capability; locks actual workspace then Intelligence; reloads persisted event/locators in supplied AppTx; applies monotonic retained-use changes, verifies durable exact receipt, ACKs original event and audits within that same transaction. Capability is reasserted between stages and after audit. It never impersonates removed/current owner or accepts arbitrary content-bearing input as cleanup authority. Repeated acknowledged events reuse verified receipt and produce no duplicate ACK/audit. Redaction revokes all retained matching versions; ambiguous legacy event can ACK only on actual zero-use proof. Worker dispatch excludes non-Planning destinations.
- Repository mutations preserve current-main methods while adding deterministic source/insight/opportunity locks, outbox events and opportunity invalidation on accepted-insight/evidence/audience edits. Pilot source execution still calls this repository's persistResearchObservations, so updated evidence invalidation is on its genuine persistence seam rather than only legacy path.

## Independent validation

Node24.23.0, Vitest4.1.12, TMPDIR=/private/tmp. Six files,25 tests PASS, zero skips:

- intelligence/infrastructure/worker-runtime-composition.test.ts
- planning/infrastructure/research-prefix-runtime.test.ts
- publishing/scheduling-reschedule-composition.test.ts
- planning/application/campaign-review.test.ts
- intelligence/presentation/audience-opportunities.test.ts
- intelligence/infrastructure/planning-invalidation-coordinator.test.ts

These use mocked SQL/transactions/transports, not an embedded/native database. Scoped diff whitespace check passed. Author's34-test batch additionally includes26 PGlite worker tests and is retained as author evidence only, not independently rerun here.

## Acceptance boundaries / root gates

Default production opportunity readiness, Planning research resolver and actual worker delivery composition remain unbound. The only injected coordinator entry currently is the explicit ForTests worker function; real API/CLI defaults do not deliver research invalidations. That is a deliberate fail-closed source checkpoint, not actual production Research→Planning handoff acceptance. Do not close Intelligence-I07/I08/I09 or Planning-P10/P11/P12 wholesale, or describe source merge as enabled production research sharing. Binding genuine retained-use readiness and default delivery needs its own accepted integration proof; fabricated ACK/readiness is prohibited.

Final source typecheck, canonical31-prefix migration application/seeded upgrade, current-source native workflow/locks and full quality checks remain root gates. Original media/provider/browser proofs are not inferred from pure tests. No further runtime edits requested by this bounded review.

## Reviewed file SHA256
- apps/web/src/modules/intelligence/infrastructure/worker-runtime.ts: dc8b45f969929500967f6d89e012a0b6039798133758ffda65fd1d01c462ddd7
- apps/web/src/modules/intelligence/infrastructure/runtime.ts: 1be8fe3736e7e552674efc48e3ad7fd21fcfe9c24e32e9354d1bdbc6afe91c79
- apps/web/src/modules/intelligence/presentation/handlers.ts: 83ed85c0e89e492d4b231ab2136a5137a6367f2afef0f8c8fe76149625fbb9aa
- apps/web/src/modules/planning/infrastructure/identity-runtime.ts: d3c0592eb48323f1c57d1020cbc81a577e361219fc54e56e2886245e4b33c397
- apps/web/src/modules/planning/infrastructure/postgres-repository.ts: e0c33fdf949420c199c983c9859e1cacce547ff570c1bfe73601d29a67563a29
- apps/web/src/modules/publishing/scheduling-composition.ts: 866fa2dc3a9ec169644152844f7d62b6519fdd21e1a3effd187d6febccd7866c
- apps/web/src/modules/planning/application/campaign-review.ts: e20519ce870412a322e9deb0ae012eacf7003d8bea74255ad056a35186b8cbbe
- apps/web/src/modules/planning/infrastructure/campaign-review-references.ts: 71d0b55deb0d7e13f1ed69155a05ddde5703d164d8dbac1491a2dbdfb774612a
- apps/web/src/modules/planning/infrastructure/campaign-research.ts: eaf119055c03e679bd8a3f47039332864f515963274255fae22778aa0860938f
- apps/web/src/modules/intelligence/infrastructure/planning-invalidation-coordinator.ts: 7c851c514dcd229eab8a1638a15be30f3406552b6c5af7a1e6cfce036f8fcd82
- apps/web/src/modules/planning/infrastructure/intelligence-invalidation.ts: 754ea4c72f57100fe02e0add30b2bea75dc0b9e2ef45bb3c1f801e632f6b620e
