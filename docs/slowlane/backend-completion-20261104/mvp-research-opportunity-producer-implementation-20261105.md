# Intelligence audience opportunity producer implementation

Frozen source candidate, not committed. Checkout `/Users/mf/dev/fastlane-research-opportunities-20261105`, branch `MichaelF/backend-research-opportunities-20261105`, base `672944195b44670913231d7b6cbcd6e24ef6869a`. Root approved the concrete plan `/tmp/mvp-research-opportunity-producer-plan-20261105.md` before source implementation. Source review is required before native effects.

## Actual scope

Only Intelligence opportunity application/repository/contracts/tests, existing Intelligence producer repository mutations, existing presentation/runtime audit definitions, and two minimal Intelligence API routes changed. No schema/model/migration/shared DB export, Planning, worker-runtime consumer binding, source execution service/test, provider, auth or browser edits/effects. Schema owner has independently allocated0024; this candidate depends on that schema and does not supply an alternative fixture/model.

`createAudienceOpportunityService` binds the private `OpportunityRepository` and `OpportunityReadiness`. It exports link/revalidate/archive/resolve on caller-owned `AppTxExecutor` and Identity `WorkspaceContext`. Default readiness throws `planning_consumer_unbound`; production runtime supplies no binding. Link/revalidation/resolution also query actual unacknowledged Planning destination events under the Intelligence fence, regardless of the readiness adapter. Archive/correction/redaction are locally available without a consumer. Content-free read DTOs preserve metadata but expose `available:false` while unbound or not current. Unknown infrastructure failures propagate.

The SQL repository resolves nonempty exact current source citations, unerased nonblank excerpt, closed revision/head origin+provider provenance, accepted customer insight, active exact-version audience, then exact opportunity version/status/identity under its FOR SHARE lock. It returns only IDs/versions/generation/exact source revisions. NULL source classes cannot authorize a new use. Known provider vocabulary is grounded in canonical0023 (`tavily`/`discovered_source`, `meta_ad_library`/`competitor_ad`); this does not claim provider text is verified. Current customer insights may be manually cited against these owner-approved current sources; no synthesis writer is added.

Create duplicate-active pairs fail typed conflict under the workspace fence plus actual partial unique schema guard. Explicit revalidate requires opportunity CAS and identical bound audience/insight identity, updates expected producer versions, emits opportunity invalidation, and cannot revive archived identity. Archive is CAS/terminal. INSERT and UPDATE omit `validation_transaction_id` so the schema-owned server guard controls that marker. No historical consumer use lineage is rewritten or inferred from today's mutable citation graph.

Existing insight edit/archive now emit exact insight invalidation and stale active opportunities. Audience removal/version changes emit audience events and stale relevant opportunities, sharing one generation per audience-set mutation. Manual/provider evidence correction stales matching opportunities; erasure archives matching opportunities, preserving the existing evidence-targeted events with explicit strict v1 protocol. Historical source dependency after insight graph replacement is retained by consumer lineage, not reconstructed by this producer. Source events therefore remain required for consumer historical revocation. Existing insight/evidence read vocabulary is preserved.

The concrete lock prefix is Identity (existing runtime) then Intelligence fence; private resolver locks sorted source heads/revisions, insight, audience, then opportunity. Insight edit/accept/archive discovers and locks old plus new source IDs in sorted order before locking insight. Manual insight creation validates sources in sorted order. Provider fact persistence discovers/locks all existing shared source heads/revisions before dependent insights/opportunities; newly inserted source rows belong to its own transaction. Erasure locks revisions in order before dependent rows. No nested transaction or new Billing lock is introduced. The existing fact persistence function receives only producer ordering/invalidation changes; execution accounting/dispatch source is unchanged.

HTTP: `/api/intelligence/workspaces/[workspaceId]/audience-opportunities` GET/POST, and `/[opportunityId]` GET/PATCH (strict revalidate/archive). Existing authenticated owner/member, mutation guard, no-store/error, HMAC receipt and same-transaction audit conventions apply. Receipt stores only existing permitted identity/version/outcome fields; exact source associations permit later tombstoning. Replay reads current availability instead of reporting old active state as current. No dashboard or copied text.

## Verification

- Preserved meaningful pre-fix RED: `/tmp/mvp-research-opportunity-producer-first-red-20261105.log`. Actual `IntelligenceRepository.archiveInsight` succeeded with version2 but emitted no insight outbox event; expected true, actual false. The exact test is now green after the source correction.
- Final controlled tests67/67 PASS, seven files: four new opportunity service/repository/producer/HTTP files plus existing source-class, idempotency, and runtime audit-registration tests. Log `/tmp/mvp-research-opportunity-pure-green-20261105.log`. No database/provider/browser/native calls.
- Full TypeScript `tsc --noEmit` PASS: `/tmp/mvp-research-opportunity-types-20261105.log`. Fresh sparse checkout initially lacked Next-generated RouteContext; official local `next typegen` succeeded with a fixed nonconnecting dummy DATABASE_URL used only to satisfy config validation. Tool-generated tracked next-env changes were restored exactly; generated declarations remain ignored locally. No env keys or real connection used.
- Biome check exit0 (one existing informational ternary suggestion in handlers, no new warning/error): `/tmp/mvp-research-opportunity-biome-20261105.log`. Diff whitespace PASS.

## Required next gates / limits

This is source-only. Controlled executors prove selected SQL and sequencing, not real0024 constraints, COMMIT, uniqueness races or lock behavior. Existing embedded Intelligence fixtures need coherent canonical0024 integration before running producer paths; no hand-modeled schema or DB test was used to manufacture green. Native source+consumer+schema integration must prove the frozen manual-evidence→accepted-insight→opportunity→campaign vertical, exact birth guards, duplicate/CAS/tenant/provenance checks, correction/redaction invalidation, actual receipt/ack/audit atomicity and concurrency. Production readiness remains unbound; no sharing/provider activation or whole-workflow PASS is claimed. The separately owned worker must consume the new persisted locator protocol before coherent activation; this producer does not silently adapt new audience/opportunity locators into legacy null locators.

## Exact file SHA256

- `apps/web/src/app/api/intelligence/workspaces/[workspaceId]/audience-opportunities/[opportunityId]/route.ts`: `28b6d927a60c7f866f0420d9ffa62933082065ec19d91a42a4793f029901482c`
- `apps/web/src/app/api/intelligence/workspaces/[workspaceId]/audience-opportunities/route.ts`: `f2d260527d533fe5c918635f6735da2786e2b5183c0b82bb19df328ca30c5544`
- `apps/web/src/modules/intelligence/application/audience-opportunities.test.ts`: `694b0b71059f9751b7ba96f27ba24719107a77d4e668800ff96c31c83bcf31fb`
- `apps/web/src/modules/intelligence/application/audience-opportunities.ts`: `02df439e7a658a9a7b9486a0e04e2cee45b6156fdd0ea2685fe53d3193cbf9ed`
- `apps/web/src/modules/intelligence/infrastructure/audience-opportunity-producers.test.ts`: `d68f19527f3a6e9bd41b7f583b9b958beeff9c11984c4fdd2ad43aeb61bb4f55`
- `apps/web/src/modules/intelligence/infrastructure/audience-opportunity-repository.test.ts`: `f30db98abf0db357caab0e77a5c71423ed7ae7b17ff53a2b414cd67717fd4256`
- `apps/web/src/modules/intelligence/infrastructure/audience-opportunity-repository.ts`: `838a4e7841256ada4a0afff4f643ea2b745aebcdcc7beda18a83803c734f25ee`
- `apps/web/src/modules/intelligence/presentation/audience-opportunities.test.ts`: `482c2beb36233491d3f986ae18721cb3b891f149ae61f98465769bef2168cfd8`
- `apps/web/src/modules/intelligence/infrastructure/drizzle-repository.ts`: `4f3b111e0e07b4b7a2f34fe0dde85f4a62c8755d4912b37fc6a6e944e80ce1ad`
- `apps/web/src/modules/intelligence/infrastructure/runtime.ts`: `88ec1dcf97a625bafd278a6753d73648b8ff2fb3733dfacb5138a6fc9013c301`
- `apps/web/src/modules/intelligence/presentation/handlers.ts`: `53bd986b7a80d06acb4f0656fe5edfaf2dabf856d9b044d48ceb289e7ea197fc`
