# Performance implementation plan

Planning artifact only. Author /root/planning. Written after independent PRD round2 and spec round2 PASS. Pending independent plan review. No task below is executed or authorized by this assignment; stop after this plan review closes. Future implementation requires a separate assignment and existing integration-owner coordination, not historical GO.

## Baseline, ownership and admission

Start future work by pinning current source/producer commits and comparing them against coverage.md: product main61486fb, recovery integration a5c241ce, partial Performance da2cc674. Preserve existing lane branches, root corrections and unpublished work; never replace an implementation lane. This planning branch MichaelF/performance-planning-20261026 contains documents only. Any future new branch must begin MichaelF/.

Performance-owned modules: apps/web/src/modules/performance/{domain,infrastructure,presentation,client}; app/api/workspaces/[workspaceId]/performance and explicitly authenticated internal performance imports/jobs. Main currently lacks these recovery modules: reconcile reviewed source into future implementation candidate before edits, preserving updated producer interfaces. No assumption that copying earlier code grants admission. Shared owners must approve db/schema/composition/journal and UI region changes; no concurrent edits to those files without allocation.

Dependency register (each is a concrete future gate, not permission requested now):

| ID | Owner/output needed | Blocks |
|---|---|---|
| D1 | Identity genuine AppTx/WorkspaceContext/ServiceWorkspaceContext, workspace locking, atomic read auth, jobs purposes | all bound operations |
| D2 | Publishing/Advertising safe setup list/verify user-context port and service resolve/verify credential port; real immutable binding/metadata | source setup and sync, no fabricated credentials |
| D3 | Billing purpose-only analytics facade/policy identity, downgrade behavior | entitled reads/new work; never privacy cleanup |
| D4 | Identity approval/binding of proposed delete-only privacy helper, erasure tombstone and restore replay policy | consent/retention/erase release |
| D5 | Planning actual acceptRecommendation same-AppTx/context/request-key contract; metadata version/tombstones | recommendation release, campaign filters |
| D6 | Creative metadata partitions/avatar/format mapping | corresponding filters; otherwise unsupported/unmapped |
| D7 | Integration owner forward migration reservation/journal/schema, shared UI ownership and isolated native DB | migration and whole-system acceptance |
| D8 | Configured protocols/Meta supported version policy/account-zone proof/YouTube scopes; source HMAC registry and Identity import-purpose approval | live sync/import acceptance |

If dependencies unavailable, record exact missing symbol/contract and keep its feature unavailable. Do not weaken auth, fabricate revision IDs or count unrun checks as passes. Brand Kit/LinkedIn outbound and other domains are consumers/dependencies only, not work owned here. GitHub #9 acceptance corresponds to this plan; #12/#13 integrated evidence belongs integration owner. Generator #16 usage/signals require a separately reviewed source/privacy definition before future ingestion; no extra event tracker here.

## Ordered vertical slices

Each slice must produce a reviewable exact source pin, independent source review of changed behavior, and meaningful checks. Native heavy suites run sequentially on verified disposable PostgreSQL, never production. Keep all external provider effects mocked/deterministic unless a later separate assignment explicitly authorizes live verification. Plan acceptance never claims implementation tests ran.

### 0. Admit and reconcile existing source

Affected: coverage.md sources; existing modules/performance/domain/{contracts,attribution,cumulative,validation,source-import-signature}.ts; infrastructure/{repository,schema,database,identity-runtime,billing-entitlement,provider-adapter,worker,source-configuration,source-connection,planning-adapter}.ts; presentation/{handlers,workspace-routes,signed-import-route,jobs}.ts; migration0009.

Compare recovery integration and performance lane diffs plus root corrective/composition commits. Preserve canonical source-binding design but repair state-in-binding equality and all new ProviderConnection fixture consumers. Inventory current actual exports/types before changing adapters; compile real dependency tree, not temporary staged facades. Record old historical tests as historical only. Gate: no duplicate module auth/db/vault, exact producer pins and known gaps recorded; D1–D8 mapped to actual symbols/proposed contracts. Deliver a docs/source admission checkpoint; do not relabel existing unapproved code approved.

### 1. Truthful read-only Analytics shell and workspace boundaries (P1,P2,P3,P10,P13)

Affected: infrastructure/identity-runtime.ts,billing-entitlement.ts; presentation/handlers.ts,workspace-routes.ts; workspace analytics/summary GET routes; client/api.ts and client/{AnalyticsDashboard,HomeSummary}.tsx; extras.tsx Analytics region with owner allocation. Shared auth/client APIs consumed, not rewritten. Export HomeSummary for Planning-owned Home integration.

Bind actual member reads, private/no-store envelopes and Billing capability. Canonical query range/filter validation and null/zero/coverage DTO; initial missing data shows unavailable/unknown, never fixture zero. Separate denied plan from provider unavailable. Adopt shared workspace generation/abort helper. Checks: bound routes unauthenticated/foreign-resource/read revoke/plan denial, bigint/null/currency DTO, unsupported filters/unmapped; browser loading/plan/unavailable/refresh/workspace-switch/signout and keyboard/mobile states. Gate: ineligible account remains paywalled and eligible account cannot see stale other-workspace data. No sync/learning enabled yet.

### 2. Verified source setup and immutable configuration (P11,P13; foundation for P4)

Affected: infrastructure/source-configuration.ts,source-connection.ts,repository.ts,schema.ts; proposed workspace sources GET/POST and sources/[id]/configuration PUT routes; presentation/handlers.ts; new client/SourceSettings.tsx integrated within Analytics. Producer-owned setup/credential adapters are D2, not duplicate vaults.

Implement exact spec user-context safe account picker/verifySetup and service-context resolve/verify; strip config state before strict binding equality. Persist immutable identity/revisions, current pointer, CAS and request receipt; reject arbitrary verified browser objects. Show owner setup/revalidation/reconnect and member safe unavailable state; different identity requires new source. Config rotation transaction retires old heads/coverage/staging and invalidates current learnings/queued handoffs; legacy unverified source stays disabled. Add required forward schema only after D7 reservation, preserving historical0009. Serialize integrated schema/journal update with owner.

Checks: actual same-AppTx context forwarding, same binding success, strict extra fields/invalid union, source-vs-upstream-account confusion, foreign accounts, same-key replay/changed hash, concurrent CAS, authoritative Meta metadata/version and YouTube no fictional metadata, rotation removes current totals. Native fresh-schema and upgrade path/catalog/FK tests before dependent slices. Gate: genuine D2 bound; unavailable-only port is incomplete.

### 3. Durable real protocol sync with evidence coverage (P2,P3,P4,P11)

Affected: infrastructure/{provider-adapter,worker,repository,schema}.ts; domain/cumulative.ts; sync POST/status GET, presentation/jobs.ts; client source/sync status and Analytics query path.

Pin configuration/owner revision at queue; bounded authenticated service claim/lease/fence, per-page prefetch resolve and commit verify under current entitlement/role. Keep provider transport outside locks. Match YouTube Pacific/DST and Meta verified account days; no arbitrary prorating. Normalize metric revisions/authoritative ordering and bigint/currency. Commit pages/checkpoints/staging atomically; publish complete coverage only after verified range completion. Preserve prior evidence freshness on partial/failure; stale correction invalidates learning. Coalesce exact active source/config/range and bound retries5, capped delay1h, expose terminal reason. Unsupported providers/filters stay explicit.

Checks: deterministic real transport fixtures for YouTube and Meta endpoint/header/pagination/report boundaries/error/nulls; source changed/revoked/expired between prefetch and commit, stale lease and concurrent worker, lower revision never replaces higher, conflict hash quarantine, cumulative missing baseline/reset/overlap, totals=series, mixed currency, large integer, old-range freshness unaffected by today sync. Native queue/page/config races and real driver arrays/date/JSON serialization. Gate: complete/partial/stale are evidence-derived; no skip counted as native success. Live credentials absence remains an explicit unmet live check.

### 4. Privacy authority and consent/retention foundation (P9,P12)

Affected: infrastructure/{identity-runtime,audit-registration,repository,worker,schema}.ts; presentation consent/jobs handlers; client/AttributionConsent.tsx. Proposed delete-only privacy helper binding requires D4 approval. Settings owner integrates export and disables inert Website visits install/copy controls; do not edit unrelated settings regions.

Default disabled; owner enable requires verified namespace and new generation. Disable without paid entitlement immediately excludes old-generation linkage, invalidates learning/pending handoffs and queues physical purge; purge status visible, re-enable waits complete. Implement narrowly proved privacy jobs that survive initiator revocation but cannot ingest/dispatch or read/export data. Identity workspace erasure/tombstone is authoritative; restore replay blocks resurrection. Establish all TTL clocks from PRD, bounded cleanup cursors/tombstone expiry and dependent invalidation before deletion. Active source config has no artificial superseded timestamp. No production database or provider erasure executed.

Checks: owner disable after downgrade, member denial, absent/fake capability, wrong job/workspace/generation/fence, revoke initiator after queue (purge still completes), deleted workspace with/without tombstone, in-flight writer cannot restore old generation, repeated purge/re-enable, all TTL boundaries including metric/decision summaries/raw heads/receipts and history markers. Gate: no hypothetical generic membership bypass; D4 bound and native races proven before linkage enabled.

### 5. Authenticated conversion and touchpoint ingestion with attribution (P5,P6,P9,P12)

Affected: domain/{source-import-signature,attribution,validation}.ts; infrastructure/{import-authority,repository,worker,schema}.ts; presentation/signed-import-route.ts and conversion/adjustment/touchpoint internal routes; workspace conversions GET; client conversion panel within AnalyticsDashboard.

Bind registry and source HMAC + separately approved Identity purpose; strict raw-body/header/path/time/nonce validation and same-AppTx nonce/business/audit commit. No owner-cookie fallback. Enforce namespace/workspace/operations, event revision identity, conversion occurrence windows, signed minor-unit adjustments. Conversion nonlinked counts may continue with consent off; never persist token or accept touchpoints then. Attribution selects fresh transaction inputs with conversion/history/consent epochs and inclusive7d tie rules; late changes enqueue bounded recomputation; unknown_history remains distinct from unattributed/disabled. Never expose linkage token client-side.

Checks: signature canonical bytes and constant-time length guard, bounded streaming body, duplicate headers/query/stale timestamp, service-only/cookie fallback attack, source namespace mismatch, nonce replay/conflict concurrent native connections; duplicate/corrected conversion/refund count, future/old imports/token TTL, late click/watermark/tie/window boundaries, cross-namespace injection, history purge and older calculation completing last. Gate: no linkage enabled without privacy/source authority; no provider-reported conversions mixed with first party.

### 6. Comparable learning and durable draft recommendation (P7,P8,P14)

Affected: infrastructure/repository.ts,planning-adapter.ts,worker.ts; domain validation/contracts; learnings and decisions workspace routes; handoff outbox schema; Analytics learning/decision/evidence panels. D5 actual Planning contract required; no generator/publisher/ad executor integration.

Build candidate set server-side, same platform/definition/partition/window, rational likes+comments/impressions, >=2 candidates each meeting thresholds. Persist exact evidence/candidates/exclusions/version/hash; tie/missing/stale yields no unique winner. Proposal state/expectedVersion; HTTP accept commits accepted+outbox only. Worker reauthorizes persisted initiator and calls Planning in same AppTx as Performance handed_off ack, unique workspace/request key/hash. Use normative lock order; invalidate before handoff on correction/config/consent/retention. Existing handed_off remains historical labeled invalid if evidence expires; no automatic draft execution.

Checks: thresholds/ties/rational ranking/incompatible denominators, malicious caller-supplied winner/candidate facts rejected; concurrent accept/dismiss, stale evidence/source/consent revoke before ack, Planning failure rollback, crash before/after commit and lease recovery ->one draft, same key changed hash conflict. Test genuine producer context types, native atomicity and actual bound routes. Gate: only durable ack shows handed_off; missing Planning integration remains unavailable, not simulated success.

### 7. Integrated UI and release evidence package (all P1–P14)

Affected: Performance client exports and assigned Analytics region, owner-integrated Home/Settings, shared db/schema/composition/journal only with allocation. Re-read current owner commits before integration. Exercise full member/owner paths source setup->sync->analytics/conversions->learning->accepted pending->Planning draft, plus consent disable/purge and downgrade. Confirm no tracker snippet, no localStorage fixture import, Relay branding, accessible keyboard/narrow layout, timestamps/provenance and all error states. Confirm Home owner facts do not masquerade unavailable as zero.

Run required native fresh and upgrade schema, scope/driver/race, actual provider contract, signed bound-route and genuine producer adapter tests, then repo lint/typecheck/test/build once on exact integrated source. Run browser workflows with isolated local fixtures/configured deterministic transport, report actual screenshots/commands/results. Native suites sequential per program resource policy; no killing others or repeated resource-exhaustion runs. Any skip/unrun/failure remains open acceptance. Live provider checks only in separately authorized environment; absent credentials never count as success.

## Verification commands and evidence (proposed, not executed)

Read package scripts and installed guides again at implementation time. Current evidence suggests commands below, but final tree must record actual invocations and explicit isolated database environment (never echo secrets):

```sh
pnpm --filter @repo/web exec vitest run src/modules/performance/domain src/modules/performance/infrastructure/provider-adapter.test.ts src/modules/performance/infrastructure/identity-runtime.test.ts src/modules/performance/presentation/jobs.test.ts --maxWorkers=1
pnpm --filter @repo/web exec vitest run src/modules/performance/infrastructure/repository.integration.test.ts --maxWorkers=1
pnpm --filter @repo/web typecheck
pnpm lint
pnpm test
pnpm build
```

Add meaningful focused suites for new source setup/config/privacy/handoff and bound routes; exact filenames chosen alongside implementation rather than pretending those tests exist today. Configure verified disposable TEST_DATABASE_URL and any current test-helper unpooled variable only after inspecting helper semantics. Native fresh/upgrade and browser commands are not currently established; implementer records actual supported command instead of inventing a pass. Unit mocks/PGlite supplement, never replace real driver proof.

Per-slice evidence: source and producer full SHAs, review report/hash/findings/dispositions, command and environment scope, pass/fail/skip counts, unmet provider checks, UI screenshots where appropriate, migration catalog diff, remaining blocker owner. A failed check blocks that slice's acceptance; revise then independently review confirmed changes. Historical6/6 or507/1/65 results are not current proof.

## Integration/migration risks and rollout design

- Partial contract generations: da2cc674 source bindings conflict with integration provider fixtures. Resolve before declaring compile; retain root corrections and native serialization fixes.
- Migration collision/legacy config: reserve new suffix, never assume0013. Additive schema disabled until verified, no identity guessing. Historical0009 remains intact; test fresh and existing DB upgrade.
- Producer authority unavailable: require actual setup/service/privacy/Planning/Billing adapters and same-AppTx types; interfaces alone cannot close acceptance.
- Retention versus references: tombstone/null evidence references prevent FKs extending raw TTL; cleanup invalidates before deletion. Verify restore erasure replay policy.
- Native calendar/currency/metadata gaps: advertise capabilities honestly and block incompatible ranking; additional providers/usage events are separately reviewed scope.
- Shared UI ownership: only assigned Analytics edits; Home/Settings imports land through owners and are required for whole-journey acceptance.

Future rollout order: reviewed source+producer contracts -> additive disabled schema -> isolated deterministic/native/browser acceptance -> owner-verified source opt-in -> entitled reads -> sync/import -> recommendations. Configuration flags can stop intake/handoff while privacy cleanup continues. Rollback disables new work, retains historical evidence subject to TTL, uses forward schema fixes; no destructive down migration or real paid effects. This planning assignment performs none of this rollout.

## Final planning consistency gate

Independent plan reviewer must read PRD, technical specification, coverage and review dispositions together, verify all P1–P14 map to slices/tests/dependencies, and report findings against this exact plan hash plus PRD/spec hashes. Any cross-document change reopens the affected stage for independent re-review before final plan closure. Final report must distinguish planning PASS from unimplemented/unverified runtime. Stop after clean plan/consistency round; no implementation task launched.
