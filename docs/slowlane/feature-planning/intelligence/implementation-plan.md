# Intelligence implementation plan

Version 2. Planning only; author /root. This document schedules future implementation and does not authorize starting it. Stop this assignment after independent plan closure and final cross-document consistency review. Historical GO in program/recovery/old plans is inapplicable.

## Approved basis and execution controls

PRD `caadcb0d360200ab2552e60f369e070125f130b9f9e60fd2ec97b1cb01a00fe4` passed /root/prd_reviewer round1 (zero findings). Specification v2 `708e811398644e79d3aed7570da40b7dda9bdbf66dcce1a305c7404c4bd82ad9` passed /root/spec_reviewer round2 after four accepted fixes (zero findings). Read these actual files and source-and-coverage.md before future code. Review versions are immutable via commits/review hashes; no old implementation approval carries forward.

Source main `61486fb99e470f2a72a39458cdc6be040989d7d4`; recovery `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`; intelligence handoff `1c5eedbfc4bd168bfda6b36ff95016f73e025d9a`/runtime `e40543c6afbaea16a631cfb6bae289fcd521f485` are separate. Default HEAD `eaae7b4...` is old starter. This docs-only branch starts on published main, not an implementation lane. Future root should admit reviewed deltas into the retained integration candidate; do not merge the blocked candidate wholesale, overwrite original cloud work, or create another implementation writer while the existing lane owns it. All new branches must start MichaelF/.

Before coding: obtain a new explicit implementation assignment, check current AGENTS.md and installed Next.js guides, fetch current producer/recovery heads, establish an exact admitted source/contract matrix and owner. If requested model routing applies, record requested/accepted settings and introspection limits; do not infer runtime model from historical text. Preserve concurrent changes and shared-file ownership. No production migration/deploy, provider paid effects, outreach, publication, account orders or ad spending in verification.

Directory shorthand below: D=`apps/web/src/modules/intelligence`; A=`apps/web/src/app/api/intelligence`; P=`docs/slowlane/feature-planning/intelligence`. Named new files are proposals; named existing files are at I unless noted. Existing domain code may be reused only after admission review and required corrections. Each slice ends with independently reviewed code plus precise passed/failed/blocked evidence; no fixture/provider-port-only completion claim.

## Dependency and ownership agreements

| Owner | Exact handoff needed | Blocks / independent work allowed |
|---|---|---|
| Root/Identity | Current actor/workspace/AppTx/capability/audit/client exports, shared membership lock ordering; foundation admitted | Blocks authenticated integration; domain tests may use explicitly test-only fixtures, never production replacement auth. |
| Root migrations | Verified deployed journal/checksums, corrected fresh baseline manifest versus existing upgrade manifest, real drizzle-kit metadata, free forward prefix after0012/0013 | Blocks DB admission. Schema/repair design and disposable tests can be prepared; never rewrite canonical0000–0011 in existing upgrade path. |
| Billing | S4 single-call quote bound to job/reservation and discriminated persisted proof amendment, actual same-AppTx producer composition; entitlement decisions | Blocks research acceptance/dispatch/capture, not manual CRUD. Existing fixed action quote is not metering proof. |
| Planning | Actual AudienceClient mount/UUID resolver/snapshot; resolveAcceptedInsight/opportunity transaction fence; IntelligenceInvalidationConsumer.deliver same-AppTx ack | Mount blocks integrated AC11; consumer blocks sharing only. No direct Strategy edits by Intelligence. |
| Root/privacy | Backup retention TTL and restore suppression ledger procedure; source licensing retention policy | Blocks live customer evidence activation; synthetic/manual test-only development can proceed. |
| Provider/operator | Current Meta official version/rights/countries/page mapping, Tavily access, configured durable scheduler/runtime within bounds | Blocks configured discovery. No credentials required to test denied/no-effect and injected transport contracts. |

Do not edit Brand profile/Rules/Products/Who buys/Proof, app shell, calendar, Billing, creative/media/personas, outbound or other domain tables. Intelligence may prepare its own adapter/types and contract request; owning producer changes must be separate reviewed deltas integrated by root. Shared UI changes only brand.tsx initialCompetitors/Competitors and extras.tsx Radar region plus necessary imports; Planning supplies Strategy mount.

## Ordered vertical slices

### Slice 0 — Reconcile recovery and establish safe integration baseline

Files/evidence: R recovery/received/intelligence.md, audit-intelligence-planning-performance.md, I reviews/billing-binding-review.md, existing D files, root test-corrections/metadata branches, P source-and-coverage.md. Produce a future implementation evidence matrix with admitted source pin, producer pins, dependency status and ownership. Compare any recoverable child drafts without assuming their existence, publication or correctness. Do not duplicate corrections already admitted by root.

Reconcile INT-BIND-01 malformed SQL with root, 02 unmetered result rejection, 03 revoked-terminal membership guard, 04 UUID fixture mismatch and 05 synthetic token/scope fixture setup/restore. These findings are inputs, not defects fixed by this planning assignment. Pin each code correction and independent review separately.

Safe setup: frozen dependency install if necessary, no secrets printed or .env replacement. Test harness must require TEST_DATABASE_URL plus INTELLIGENCE_TEST_DATABASE_CONFIRMED=1, verify disposable database name/host against explicit isolated allowlist and refuse production targets, with no normal DATABASE_URL fallback. Bound-route harness may set DATABASE_URL equal to the verified disposable target only for that subprocess. Use separate fresh DB and upgrade DB; root schedules heavy native suites sequentially. Respect measured cloud resource constraints; no killing other lane processes or repeated known-failing UID0 PostgreSQL setup.

Schema prerequisite package: before any Slice3 dependent acceptance, prepare the S2 extension superset (sourceClass/manual kind mapping, evidence/insight window/limitations/method/sampleCount, opportunities, erasure tombstones and dispatch/proof extensions) alongside the root fresh/upgrade recovery manifests. Intelligence authors domain schema/payload proposal; root allocates an unused forward prefix after reserved0012/0013, generates/reviews actual metadata and applies both fresh and existing-schema paths only to verified disposable databases. Test legacy-row defaults, tenant FKs/checks, source classification, erasure tombstone preservation, upgrade data retention and repeat/adoption manifest behavior. New fields/features stay disabled until consuming slice code is admitted. Do not infer production application from disposable results.

Exit: exact admission matrix, current export signatures, correction ownership and verified test target. Extension package may remain blocked independently of baseline competitor work, but Slice3 cannot start schema-using API/UI acceptance or claim complete until the reviewed superset and both disposable migration paths are actually admitted/tested. Slice4/6 reuse this package and require any further schema amendment admitted before its own dependent acceptance. Auth/db unavailable remains blocked. Tests listed below are planned, not executed.

### Slice 1 — Persistent competitor journeys with honest Radar baseline

Use/repair D domain/errors.ts, application/commands.ts, application/idempotency.ts, infrastructure/{schema,drizzle-repository,runtime}.ts, presentation/{handlers,http,client}.tsx/ts, A workspaces/[workspaceId]/competitors[/[competitorId]]/route.ts and capabilities/radar routes. Preserve repository filenames rather than create parallel command stacks. Add domain DTO/version parser file as needed.

Implement current owner/member same-AppTx guards, workspace/domain mutex and safe errors; versioned add/edit/archive with normalized site uniqueness and explicit numeric Meta page mapping. Names/description/URLs obey S2. No fetch on save; no fixture/browser import. Receipt scoped by actor/workspace/operation, keyed digest, scrubbed-state failure, 24h policy and safe current replay. Keep M visual Competitors layout while mounting authenticated CompetitorClient; cancel writes nothing, errors preserve same-workspace draft, successful toast only after commit. Radar initially shows real active count and never-run/unavailable states with source-free honest copy even without any providers.

Migration dependency: root-approved fresh/upgrade manifests in Slice0; no direct application of malformed0004. Root owns shared drizzle config/journal/snapshot and prefix. Domain schema definitions/repair SQL are reviewed against real generated metadata; no duplicate receipt constraint or fabricated snapshot.

Acceptance/tests (AC1–4,13–15): real route+repository owner/member/signed-out/A-B/foreign IDs; native stale update and simultaneous duplicate-site/idempotency/body-mismatch races; arrays/ISO Date/JSON through actual driver; persistence across restart+second client; Brand/Radar list/count consistency, empty state, cancel/remove/pending/network error and workspace-switch old response suppression. Deliberately missing Identity returns unavailable with zero writes. Local source tests alone do not close authenticated browser acceptance.

Exit: manual competitor flow admitted and provider activation still disabled; independently review code and current migration evidence before integrating. Next slices can build atop it without live research.

### Slice 2 — Ordered audience segments and Planning stable-ID handoff

D presentation/client.tsx AudienceClient, handlers.ts audiences methods, infrastructure/drizzle-repository.ts audience set/lookup and schema.ts, A audiences/route.ts and audiences/[audienceId]/route.ts. Preserve actual export `AudienceClient({notify})`; do not promise nonexistent AudienceDrawer/AudienceList exports. Add typed `application/consumer-queries.ts` (proposed) exporting resolveAudience with supplied AppTx/current trusted context.

Implement atomic expectedSetVersion PUT with stable UUIDs and clientRowKey mappings, max50 unique names, name swaps under temporary transactional archive, explicit omission archive, position/version rules, empty set and dirty-close confirmation. All invalid input fails before partial commit. Opportunity links will later stale on audience version changes. Publish exact DTO/client integration note to Planning. Planning-owned change in strategy.tsx mounts the existing exported component, replaces positional/fallback links with UUID resolution and snapshots versioned names for historical campaign interpretation; no calendar changes. Coordinate this as a producer-owned reviewed integration delta.

Acceptance/tests (AC1,3,11): native concurrent set writes one409, invalid row full rollback, duplicate names/IDs, swapped names, stable IDs after rename/reorder; audience client Done/Discard/failure/conflict draft preservation/switch. Integrated Strategy invalid/missing/archived IDs must render unavailable rather than avatars[0]; historical snapshot remains interpretable. Component export alone is not an integrated pass.

Exit: audience service/client ready; AC11 marked blocked until Planning actual mount/route test evidence exists. Manual intelligence work proceeds without goals/angles/campaign edits.

### Slice 3 — Reviews, source evidence, cited insights and Trends in Radar

Prerequisite: Slice0 root-reviewed S2 extension superset is applied and tested through both disposable fresh/upgrade manifests, with exact source/migration pins recorded; until then schema-using tests/acceptance are blocked. Extend D infrastructure/schema.ts/repository and presentation/handlers.ts as S2/S3; additive A evidence/[evidenceId] GET and insights/[insightId] GET, existing create/correct/redact/insight actions. New D presentation/{research-panel,evidence-editor,insight-editor}.tsx and typed DTO/client helpers, mounted from Radar region extras.tsx only. Reuse existing modal/table/control system; no app shell or new global navigation.

Manual create explicitly distinguishes kind=manual_customer/trend_source and sourceClass with constrained combinations; trends require window/limitations. Legacy manual creation honestly defaults observation, never inferred review. Correction preserves immutable classification, appends revision and stales linked insights. Draft/edit/accept/archive uses exact sources and current versions; edit returns draft. Trend acceptance requires window+limitations; quantitative/customer sentiment presentation is owner interpretation with method/sampleCount, never Slowlane verified. Escape text and safe references; no attachments, scrape or automated synthesis.

Lists/filters/details use paged view=paged-v1 and signed workspace/filter cursors; old array clients remain bounded with explicit truncation. New panel handles member read-only/owner actions, loading/empty/no-provider/error states, keyboard focus, dirty close and retry keys. Add evidence/insight detail routes through existing strict handlers rather than unguarded lookup.

Acceptance/tests (AC1,3,5,6,13): manual review vs observation vs trend persistence/filter; invalid combinations/provider spoofing/kind-change denial; current/foreign/redacted/stale citations; unsupported windows/counts; accepted insight edit resets draft; malicious HTML/URL/query credential denial; pages stable with filter and tenant/tampered cursor attacks. Actual Radar panel browser flow creates source→draft→accept/archive and shows source/time/limitations without provider configuration. Privacy slice4 must be complete before any live customer ingestion; development uses synthetic content only.

Exit: requires actual admitted extension-schema migration evidence before recording route/repository acceptance; review/customer/trend manual workflow complete in synthetic isolated environment, retained as unavailable for live sensitive input until privacy/backup gate closes. No customer_analysis/trends provider path enabled.

### Slice 4 — Erasure, retention, opportunity links and safe cross-domain use

Files D infrastructure/{schema,drizzle-repository}.ts, application/idempotency.ts/research-worker.ts, proposed application/consumer-queries.ts and infrastructure/retention.ts, new audience-opportunities handlers/routes and UI inside research panel. Consume the Slice0 root-allocated/admitted extension superset for opportunities, tombstones, sourceClass/windows and proof extensions; if implementation changes that schema, root must review/apply/test its additional migration before dependent acceptance. Do not claim these fields existed at I or postpone their admission until after Slice3 tests.

Create active opportunity links only from current accepted customer insight and active audience/version, with unique active pair and no copied text. Revalidate/archive explicit versioned commands; any insight/source/audience change makes link stale and blocks use.

Implement common-fence correction/redaction graph, all-revision payload/URL/identity removal, dependent insight text removal, receipt scrub and source association, input/query scrubbing, job fence/cancel, keyed identity tombstones and content-free outbox. Enforce 365-day maximum content retention/earlier license TTL, terminal query cleanup24h, receipt24h; erasure uses same path. Backups/restore suppression and key-retention design must be root-reviewed before real customer input. Tombstone check under new key/after receipt expiry prevents known provider identity resurrection; unknown new manual content is explicit fresh command per spec.

Implement IntelligenceInvalidationConsumer port/resolveAcceptedInsight/resolveAudienceOpportunity fences; Planning implements actual deliver(tx,event) with stable receipt/appliedGeneration and same-AppTx cleanup of copied text/cancelled drafts. New sharing disabled until bound, no pending ack counted delivered. Domain system outbox/retention work uses genuine intelligence purpose capability and immutable event binding independent of revoked original owner; cannot copy new content. Add outbox retry/backoff/age reporting and user-visible localComplete/pending destinations. No generic auth bypass.

Acceptance/tests (AC6,7,11–13): redact inspect every revision/insight/job/query/receipt/cache, replay original+different bodies under scrubbed key, provider reingest after24h/new key, late result, key loss fail-closed; opportunities stale/revalidate including audience rename/archive; retention same erasure path; native correction/accept/export/redact races. Consumer duplicate/reordered/failed acknowledgements and missing consumer remain pending; same-transaction copy/redact race ensures no stale use. Simulate backup restore only on isolated DB, replay erasure ledger before reads/dispatch. Actual backup policy remains a root-dependent activation blocker.

Exit: local privacy flow independently reviewed/tested; sharing passes only with real Planning consumer integration. Public discovery/manual local records do not depend on Performance attribution or successful consumer delivery.

### Slice 5 — Versioned discovery APIs and real bounded transports

Repair D infrastructure/providers/{shared,meta-ad-library,tavily-search}.ts, infrastructure/provider-config.ts, runtime.ts, worker-runtime.ts, application/research.ts, presentation/handlers.ts/client.tsx and A capabilities/radar/research-jobs/research alias routes. Implement one validated readIntelligenceConfig shared by API/worker/transport: META_AD_LIBRARY_ACCESS_TOKEN/API_VERSION/COUNTRIES/RIGHTS_CONFIRMED; TAVILY_API_KEY; INTELLIGENCE_RUNNER_ENABLED, INTERNAL_JOB_TOKEN/SCOPES and INTELLIGENCE_IDEMPOTENCY_HMAC_KEY. Never print secrets; wrong guessed aliases do not enable capabilities.

Keep legacy Radar status/newestRefresh/array and capability research object, add view=v2 DTOs and exact view rejection. V2 Radar selects one competitor for one explicit Refresh; one command/call/reservation/job, no hidden fan-out. A legacy multi-target client receives meta=false/single_target_client_required; stale multi-ID POST rejects before reserve. Preserve POST research-jobs/:id action cancel and research aliases, not a new /cancel shape. Source queries one explicit search, only discovered_source classification. Provider scope/version/configured rights/mapping and other prerequisites checked before any acceptance; analysis requests remain503/no jobs.

Transport tests use injected fetch/vendor-shaped deterministic fixtures only, no paid network calls. Verify fixed endpoints, auth request construction, bounds15s/1MiB/max100 or10, redirects error, invalid/missing/oversized/rate-limit/malformed success/zero/partial. Meta paging partial, no invented observed time; Tavily include_usage request ID+usage units kept distinct from approved credit price. Recheck official vendor docs before enabling live protocol and record current supported version; no old script version assumed current.

Acceptance/tests (AC4,5,8,13): missing each prerequisite→zero jobs/reservations/effects; config reader equality; unchanged recovered Radar component against legacy handlers and migrated v2 panel against v2; invalid views, legacy stale multi-target denial, both aliases permission parity. Distinguish last successful batch and latest failed refresh in UI; never replace prior good results with unavailable/empty. No fixture adapter reachable in production.

Exit: reviewed transport/contracts and honest UI only. Dispatch disabled until Slice6 actual Billing, scheduler and recovery gates close; transport tests are not live research proof.

### Slice 6 — Durable one-call research, Billing unknown states and revoked-terminal recovery

Core D application/{research,research-worker,worker}.ts, infrastructure/{worker-runtime,drizzle-repository,research-billing-evidence}.ts, cli.ts and A internal/worker/route.ts; producer-owned Billing research-billing-adapter/consumer-contracts amendment integrated by root, not edited from this lane.

Acceptance transaction rechecks owner/input versions/config/generation, same-AppTx quote/reserve+job+receipt, semantic active dedupe, max5 active and20/hour. Claim sets exact lease/fence and prepared intent; immediately-before-send transaction rechecks current owner/cancel/ref versions/config/lease/reservation and atomically commits prepared→sent authorization point. Exactly one provider attempt; no sent-intent retry, including crash before response storage. Per-job one immutable response proof and one quote/reservation; separate explicit jobs for other competitors. Fair workspace candidate scanning; bounded worker/CLI use same guarded service and persist outbox/expiry sweeps with no browser dependence.

Queue deadline5min, lease90s, total runner≤60s with remaining abort budget; renew/reconcile fences as specified without new discovery dispatch. Complete zero/partial/success atomically with batch memberships; reuse unchanged evidence but keep every batch's captured target/revision. Corrected provider content invalidates prior insight without self-cancelling this batch's own valid generation. Invalid/stale/cancelled output cannot attach evidence; previous successful results survive.

Actual operational-entry validation task: retain a strict POST internal/worker body ≤2KiB with only `maxJobs` integer1–10 default1, `maxOutbox` integer0–25 default10 (a deliberate tightening within spec cap100), and `maxRuntimeMs` integer100–60000 default30000. Unknown fields, actor/workspace/job/source/result/completion overrides, floats/negative/over-cap values and conflicting controls reject before runner work (422; byte overflow413). Identity requireServiceCapability(request,'intelligence.jobs.run') authenticates the route: missing/invalid token→401, wrong/disabled purpose→403, missing shared composition→503. No cookie/session substitutes for service capability. CLI obtains serviceCapabilityForCli for the same purpose and invokes the same bounded runner; absent/invalid token/scope config exits nonzero/unavailable without work. Define CLI `--max-jobs`, `--max-outbox`, `--max-runtime-ms` with identical defaults/caps; retain existing `--limit` as a documented alias for maxJobs and reject simultaneous alias/canonical flags, unknown flags and any actor/workspace/completion argument. No implicit environment-derived tenant override.

Add actual HTTP route/runtime and CLI entry integration tests on the disposable DB with synthetic token/scopes restored in finally; production factory is exercised with injectable test-only transport, not mocked lifecycle authorization. For every missing/invalid/wrong-purpose capability, bad/oversized body/flag and override attempt, assert zero job claims, provider calls, Billing reservations/captures/releases and outbox deliveries, and unchanged DB rows. Valid bounded HTTP and CLI calls must reach the same runIntelligenceWorker service with normalized controls, real purpose capability and persisted tenant/initiator loading; compare counts/state against identical seeded inputs and prove no caller-supplied authority. Test wrong-purpose branded capability/disabled scope using actual Identity assertion and CLI missing-config behavior separately. These operational tests complement per-job current-owner and forged settlement tests; they do not substitute for them.

Close INT-BIND-02 using valid unmetered result commit with billingState unknown/reservation retained and zero capture/release/redispatch. Add discriminated never-dispatched proof and single-call observed proof; Billing validates real persisted operation/catalog/metering. Terminal reconciliation owns genuine assertServiceCapability and exact operation/reservation/provider/initiator/fence checks, no current-owner wrapper on known cost-only completion after revocation. Keep current owner mandatory for new commands/pre-send and content attach. External outcome lookups occur outside DB locks; stage immutable result then reacquire transaction and fence before settle. Lease-expired reconciliation acquires a new reconciliation fence, cannot repeat discovery. Unknown indefinitely pending/alerted until trustworthy evidence, never timeout refund.

Fix INT-BIND-04/05 with UUID test reservations and synthetic internal token/scopes restored in finally. Missing real producer agreement/proof/quote is activation-blocked, never replaced by stub success or invented provider ID/lease for non-dispatch.

Acceptance/tests (AC8–10,12–15): native actual-worker+actual-Billing metered capture and rollback; unmetered/malformed-usage valid result unknown; zero result nonzero usage; pre-send member revoke/cancel denies call; revoke after send settles existing cost but attaches no content/new spend; expired lease and forged/foreign/stale proof denied; crash prepared vs sent vs response vs commit; exactly-once result/settlement across duplicate completion; queue/lease sweep; scope dedupe one reservation; separate jobs for two targets with known/unknown outcomes; cross-tenant fair scheduling; target edit/archive/source correction/redaction races; membership changes ordered by shared lock. No single-session PGlite test substitutes for concurrent native sessions.

Exit: code review closed and exact native producer/source proof; configured discovery remains disabled until operator/provider live acceptance performed under a separate future authorization. No live paid requests in this assignment or its verification plan.

### Slice 7 — Integrated acceptance and staged release readiness report

Root integrates only independently reviewed exact source pins with current Identity/Billing/Planning/migration deltas. Verify diff has only assigned regions/modules and no fixture import, secrets or unrelated rewrites. Run `pnpm --filter @repo/web lint`, `pnpm --filter @repo/web typecheck`, `pnpm --filter @repo/web test`, and `pnpm --filter @repo/web build`; use exact installed scripts/version and record tree/environment. Focused suites: D infrastructure database.integration.test.ts/bound-routes.integration.test.ts, application research-worker/idempotency tests, provider tests and presentation client.integration.test.ts plus new meaningful opportunity/redaction/native concurrency tests. Root owns sequential heavy runs on verified disposable native PostgreSQL. Skipped/killed137 or tests without correct producer/source pin remain unverified, never passes.

Actual authenticated browser acceptance must cover M-owned Brand/Radar regions and Planning-integrated Strategy, two workspaces/roles, second client/reload, in-flight switch/access revoke, every Radar status/previous batch, manual review/trend→insight→opportunity→correction/redaction/pending ack, keyboard/focus, conflict draft preservation and single-target Refresh. Without an authenticated isolated test session, report blocked and do not count component tests as browser evidence.

Measure PRD performance targets on declared synthetic dataset (50 audiences,100 competitors,10,000 revisions),50 concurrent workspace sessions, p95 list/save<1s, healthy scheduler claim<60s; safe telemetry counters/status/latency only. Verify stalled/unknown/invalidation alerts and no raw excerpts/URLs/credentials. Usability target≥70% of10 opt-in owners remains a future research task, no outreach requested here.

Stage checklist: baseline manual/persistence/privacy/UI only after migrations,retention,Identity and tests; discovery after actual producer/config/rights/runner/approved budget/live proof; sharing after Planning acknowledgements/fences; synthesis remains disabled and explicitly unimplemented. Root future release switch may disable new acceptance/dispatch while preserving status/manual records and narrow terminal settlement. Rollback disables capability, retains additive schema/evidence/erasure tombstones; no destructive down migration or production reset.

Exit report links exact code reviews, commits, test commands/results and every AC's passed/failed/blocked status. This future readiness report is not deployment or spending approval. No domain fully complete claim while browser/native/consumer/provider gates remain blocked.

## Acceptance coverage by slice

| AC | Primary slice | Required integration dependency / risk |
|---|---|---|
| 1 | 1,2,3,6,7 | Identity current transaction/capability; no tenant/role bypass |
| 2 | 1,5,6 | shared Brand/Radar, immutable historical membership |
| 3 | 1,2,4 | native receipts/version/name-swap races and client epochs |
| 4 | 1,5,6,7 | legacy/v2 DTO compatibility, latest-vs-previous projection |
| 5 | 3,5 | manual kind/class mapping, actual new Radar panel |
| 6 | 3,4 | current citations/windows/method, opportunity version invalidation |
| 7 | 4,6 | complete erasure graph/tombstone/backup restore suppression |
| 8 | 5,6 | approved provider/Billing/runner prerequisites, zero-work denial |
| 9 | 6 | one-call intent/lease/fence/recovery and native races |
| 10 | 6 | producer-owned discriminated proof, actual ledger rollback/unknown |
| 11 | 2,4,7 | Planning mount/resolver/snapshots, audience opportunity use |
| 12 | 4,6 | real consumer ack/generation fence, pending is not delivered |
| 13 | 1,3,5,7 | origin/envelope/secrets/metrics/plan decisions |
| 14 | 0,1,6,7 | root fresh+upgrade manifests and INT-BIND01–05 fresh evidence |
| 15 | 7 | code review/full checks/authenticated journeys/live gaps explicit |

## Document closure gate for this assignment

Independent reviewer must read the entire actual plan plus final PRD/spec/inventory/reviews, challenge ordering/ownership/test coverage and cross-document consistency, issue findings and re-review revisions until one full round reports zero findings. Persist exact SHA-256s and dispositions in reviews/. Closure authorizes only delivery of these planning documents. Do not implement after closure.
