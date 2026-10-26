# Publishing implementation plan

Planning only; stop after independent plan and final three-document consistency gates. No code, migrations, deployment, provider calls or publication authorized. Written only after PRD round1 PASS and full spec round2 PASS (`51ca5d4a97286ac13c090fdf7563c21aa745574d416c2a28ad6afd061790491b`). Status: draft for independent plan review. P1–P8 refer to reviewed prd.md; technical-spec.md defines interfaces/state/bounds. Source-and-coverage.md pins D/U/R; this docs branch is not a runnable implementation branch.

## Execution prerequisites for a later assignment

1. Root selects exact reviewed integration baseline after fresh fetch, diffs original Publishingbd7, reviewed callbacke9, unreviewed7837 composition, current R and any surviving writer state. Preserve tags/branches/drafts. Do not wholesale merge unreviewed heads or code from this template-rooted docs branch. Re-read AGENTS and installed Next.js guides before code. Any new branch starts MichaelF/ and no implementation lane is reused for this planning package.
2. Root assigns one file/module owner per worktree, including shared UI function regions and migration metadata. Publishing writer owns only module/API paths below; Creative, Planning, Performance, Billing and Identity own producer changes. Workers are not alone and must preserve concurrent edits. A later implementation assignment must separately establish requested model routing if it requires a model; planning reviews here record real agent identities rather than invented routing.
3. Owner contract freeze is a reviewed source/interface checkpoint, not assumptions: supplied-AppTx Identity service terminal helper/audit; Billing current-owner and worker capacity; Creative immutable MP4 readiness/provenance/ranges/retention; Planning campaign/policy bridge; Performance authorized consumer. Missing producer blocks its dependent slice, not unrelated persisted drafts/read. No fake owner/version IDs, nested transactions or unavailable-only replacements of implemented providers.
4. Verify an explicit isolated test DB with TEST_DATABASE_URL and unpooled equivalent if required; never fall back to production DATABASE_URL. Root owns sequential heavy/native suites, metadata and real browser harness. Record exact source pin/commands/results; skip/killed is not PASS. Credentials/grants remain unavailable; no live effects in verification.

## Ordered vertical slices

Each slice closes with meaningful tests and independent source review at a stable pin before integration. New files below are proposed additions, existing paths refer to R. Producers must review their actual final exports before consumer binding. Avoid opportunistic rewrites.

### 1. Honest connected-account read and draft persistence (P1,P2,P7,P8)

- Inspect/reuse `modules/publishing/composition.ts`, `contracts.ts`, `presentation/handlers.ts`, `presentation/errors.ts`, `infrastructure/{repository,schema,audit}.ts`, `client/connections-client.tsx`, existing API `publishing/workspaces/[workspaceId]/{accounts,drafts,requests}/route.ts`.
- Add/extend versioned scoped DTOs, capability reasons and command-result idempotency; draft edit route `drafts/[draftId]/route.ts`. Add bounded platform 'other' name, details and saved-only receipt. Auth-scoped reads operate atomically, member commands and owner-only surfaces enforced; use shared mutation guards/envelopes.
- Publishing Integrations social region imports domain-owned component, preserving Advertising subsection and Performance website placeholder/component contract. No localStorage fixture import, no fake account quota/60-day guarantee. Empty/draft operations work even without provider config.
- Acceptance: unauthenticated/foreign IDs/removed membership fail; reload and workspace switch isolate data; same command replays, changed intent409; invalid bounded request rejected. Extend existing `bound-routes.integration.test.ts` and add client workspace-generation tests. Native test includes actual arrays/JSON/timestamps through postgres.js/Drizzle.
- Dependency: Identity runtime baseline. Risk: D lacks all product/runtime dependencies; changes belong only future root-selected recovery baseline.

### 2. OAuth, capacity evidence and credential lifecycle (P1,P7)

- Reconcile `application/{oauth-connections,oauth-candidates,oauth-maintenance,ports}.ts`, `infrastructure/{oauth-protocols,credential-vault,secrets,capacity-evidence}.ts`, composition config/capabilities, static callback routes `publishing/connections/{tiktok,instagram,youtube,linkedin}/callback/route.ts`, candidate routes `publishing/oauth/[workspaceId]/[flowId]` and `/select`, connection start/disconnect routes.
- Bind real Billing `application/publishing-capacity.ts` and `infrastructure/consumer-runtime.ts` owner exports via supplied AppTx. Preserve original capacity op/connection/reservation/result/version and audit receipt; same provider identity reconnect does not reserve a second slot. Current-owner callback cannot fabricate worker lease/outbox. Worker reconciliation uses real capability/fence proof.
- Reconcile reserved0013 draft only after root confirms availability; Billing0012 prerequisite nondeferrable composite uniqueness. Add no fake legacy successful evidence. Root serializes generated journal/snapshot work. Add tenant-composite credential account FK, flow replay/version CAS and invalid legacy quarantine as required by schema diff.
- Keep encrypted historical key reads during rotation; reconnect/refresh CAS cannot overwrite current grant. Disconnect commits disabled before remote revocation intent; failed revoke reports pending. No new public effects.
- Acceptance/tests: OAuth denial, expiry/replay, substituted candidates/provider/actor, reconnect/refresh races, concurrent capacity, removed owner, foreign credential, missing/tampered/old-key config and revocation. Extend `oauth-connections.test.ts`, `oauth-maintenance.test.ts`, `oauth-protocols.test.ts`, `secrets.test.ts`, `route-inventory.test.ts`, `bound-routes.integration.test.ts`; native capacity+callback concurrent sessions. Existing test fixtures alone never certify live OAuth.
- Dependencies: Identity/Billing producer reviews plus migration owner. Unreviewed7837 and old route collision must be diffed, not silently reintroduced.

### 3. Reviewed immutable placement and temporary-retention lifecycle (P2,P3,P4,P7)

- New `application/placement-service.ts`, `application/review-retention-cleanup.ts`; extend `domain/{approval,lifecycle,time}.ts`, `contracts.ts`, `application/ports.ts`, `infrastructure/{repository,schema}.ts`; add versioned placement/review/confirm routes under `publishing/workspaces/[workspaceId]/placements/`.
- Integrate Creative ready manifest/provenance/mandatory-labels/immutable-range contract via owner-supplied `modules/creative/application/asset-port.ts` or actual current producer export (path must be confirmed, not copied); Planning campaign facade via its `infrastructure/identity-runtime.ts` owner export. Null campaign bypasses external lookup.
- Extend retention consumer contract beyond existing `retain/release(placementId,revision,assetVersion)` explicitly: idempotent reference `{workspaceId,placementId,revision,reviewId,kind:'temporary'|'active'}`, promote temporary→active atomically with confirm, release exact reference only. Creative owns actual reference persistence/deletion guard; Publishing owns review status and cleanup intent. Type-check both producer/consumer before wiring. No duplicate reference counting via fabricated IDs.
- Review snapshots all approval fields and provider policy revision, expires15m before confirm; confirm rechecks dependencies/digest/time/current role atomically across≤20 destinations. Owner additionally authorizes automated placements. Schedule job notBefore=scheduled instant, correct existing minus15m deadline to scheduledAt+15m. Retain approved immutable bytes; source edits cannot alter them.
- Cleanup durable bounded expired/abandoned/superseded pending reviews, same workspace lock/version CAS as confirmation, same AppTx release; confirmed/unknown media preserved. Failed release retains evidence and retries/alerts. Add dedicated `review-retention-cleanup.test.ts` plus native confirm-vs-expiry race/repeated cleanup/restart test.
- Acceptance: all approved field mutations and stale review fail; foreign asset/campaign fails; DST invalid/ambiguous, future≤366days, exact boundary; all-or-none batch confirm; active media delete blocked, expired unconfirmed review eventually releases. Test digest/canonical payload with actual provider options/labels/provenance.
- Dependencies: Creative retention/provenance facade and migration review. Missing proof must return blocked reason, not empty fake mandatory labels.

### 4. Dated calendar, safe reschedule/cancel and Studio scheduling (P2,P3,P4,P8)

- Extend `client/calendar-client.tsx`; add `client/schedule-panel.tsx`, `client/publication-summary.tsx`, `application/calendar-query.ts`; update `presentation/handlers.ts` and new calendar/placement command routes. Publishing owns only Calendar region `components/fastlane/strategy.tsx`.
- Creative owner imports SchedulePanel/PublicationSummary in `components/fastlane/studio.tsx` PostDetail/Library; Publishing does not replace whole Studio. Implement review→confirm flow, exact date/zone/offset and immutable fields, inline accessible errors/review focus. Library distinguishes generation readiness/publication and partial destinations.
- Server range limits62days/page100, half-open UTC range for selected zone; selected day filters actual date, real Today. Planned drafts shown distinctly, unscheduled remain Library. No repeated full schedule list in every day drawer.
- Reschedule fresh review + version/job CAS; cancel atomically invalidates unclaimed job,409too late after claim, no remote-delete claim. command replay and changed-intent conflict covered.
- Acceptance: real browser month/day/Today/DST/zone/reload/two-workspace flows plus native reschedule/cancel-vs-claim competition; successful destinations remain stable after failed sibling. Existing UI screenshots guide preservation, actual browser interactions establish behavior.
- Dependency: slice3 contract; owner-shared UI merge and browser harness overlap blocker resolved by Identity owner.

### 5. Owner automation/disclosures and canonical Planning bridge (P6,P7,P8)

- Extend `domain/policy.ts`, `application/policy-service.ts` (new), repository policies/allowances/defaults schema, policy/default route and client components. Planning owner updates Agent/PostLabels regions in `components/fastlane/settings.tsx`, `modules/planning/infrastructure/{identity-runtime,relay-runtime}.ts` and its account/calendar consumer bindings.
- One Publishing authority for account/mode/zone/limit/disclosure defaults; bridge/remove competing effective Planning policy state through reviewed migration/compatibility adapter, not two independent writes. Explicit account selection; warmed modes require verified Provisioning handoff. Required labels from Creative and adapter stay locked, optional defaults only new revisions.
- Server limit integer1..10, account/mode-scoped reservation and current policy version; zone change defers until old/new days both advance, no allowance reset. Policy edit requires new automated approval confirmation; disabling only fences unclaimed automated jobs. Manual approved schedules remain independent.
- Acceptance: API invalid limits, owner/member downgrade, mandatory-label bypass, policy stale generation, two-account mapping and zone/limit boundary contention. Native transactional allowance tests; Planning and Publishing contract compile tests plus browser Agent/PostLabels. No open-ended Relay delegation.
- Dependencies: slice3 and owner contract freeze; required disclosure capability unknown→blocked rather than assumed default false.

### 6. Bounded durable dispatch and provider evidence (P4,P5,P6,P7)

- Add `application/publication-runner.ts`, `application/publication-reconciliation.ts`, `application/terminal-outcome.ts`, server-only `runner.ts`/`cli.ts`, internal bounded authenticated run route and future package script; extend existing jobs/attempts/evidence/feed/settlements repository/schema. Use Identity service capability/terminal owner export, never synthetic actors.
- Reuse/extend provider adapters `infrastructure/providers/{tiktok,instagram,youtube,linkedin}.ts`, provider contracts/transport and OAuth protocols. Record official endpoint/version/disclosure/size policy references before changing transport; configure five mode capabilities independently. Bounded private versioned media range transfer/allowlisted upload destination/15s requests; no networking under DB locks.
- Claim lease60s/fence+heartbeat20s,≤20batch/≤30s runner, DB clock, auth/dependency checks before durable effect marker and network. Pre-effect safe retry5attempts max, jitter30s/2m/5m/10m inside+15m deadline. After effect marker ambiguous/crash becomes lookup only; resume transfer/submission only with documented same-operation protocol safety or definitive non-acceptance evidence.
- Normalized ack/processing/inbox/public/failed/unknown; public requires verified ID/evidence, no queue/upload-as-Posted. Automatic read-only reconciliation≤12checks/24h then unknown needs attention; manual check≤1/hour starts bounded lookup budget. Fresh placement after unknown must explicit duplicate-risk acknowledgement/new identity, preserve original evidence/allowance.
- Acceptance/native tests: competing claims, restart before/after marker, stale fence, auth revoke blocks new effect but genuine terminal settle succeeds, allowance cap/release/unknown retention, deadline no early/catch-up dispatch, confirmed safe retry vs blind resend denial. Deterministic transport fixtures all5modes for public/inbox/processing/timeout/rate/revoke; malicious URL/redirect/range/oversize rejection. CLI/service route rejects bad purpose/limits and caller tenant controls.
- Dependencies: slices2,3,5 and real service-terminal/Creative range producer. Missing live credentials leaves live-proof blocked; no public post or ad/purchase call during tests.

### 7. Consumers, observability, recovery and release readiness (P1–P8)

- Add server-only `modules/publishing/public.ts` organic account/calendar/outcome consumer facade; bind Planning `PlanningAccountPort/PlanningCalendarPort`, Performance `infrastructure/publishing-connection.ts` authorized context consumer, and Advertising vault-purpose consumer without broad secret lookup. Existing source IDs alone cannot grant access. Performance owner component `client/AttributionConsent.tsx` imported by Integrations; preserve tracker source readiness truthfully.
- Add structured redacted metrics/audit for due latency, unknown age, lease conflicts/attempts/grant failures/public vs inbox and alert thresholds from spec. Durable cleanup for expired reviews/OAuth secrets; retain unknown operations/allowance/media,374day redacted history/replay keys, workspace deletion coordination. Feed resync communicates expired cursor.
- Acceptance: producer/consumer contract tests on exact supplied-AppTx, stale/foreign actor and service scopes, no token/private URL/caption leaks, retention cursor resync, delete/tombstone limits, cleanup/recovery restart. Browser empty/populated/owner/member/removed-member/two-workspace state across all owned surfaces.
- Root sequential full checks on reviewed stable integration: `pnpm --filter @repo/web lint`, `pnpm --filter @repo/web typecheck`, `pnpm --filter @repo/web test`, `pnpm --filter @repo/web build`; focused native integration suites with verified TEST_DATABASE_URL, schema/catalog parity and real signed-in browser harness. Record precise commands/results/source SHA, skips and unavailable capabilities. Re-run after fixes, never transfer a PASS to newer bytes.
- Rollout rehearsal only on isolated environment: additive migration then drafts/reads then configured capability flags then bounded runner. Flags default unavailable for each mode, no auto effects from migration. Verify rollback disables new dispatch, keeps reconciliation-only capability, never rewinds effect-marked jobs or drops evidence. Any live pilot requires future explicit authorization and safe provider accounts; this plan does not authorize it.

## Dependencies, migration and integration risk ledger

| Risk/dependency | Concrete mitigation / gate |
|---|---|
| Default template D differs from published UI U and recovery R | Docs-only branch contains no app changes; future root selects reviewed integration base and exact source diff before slices |
| Unreviewed composition7837/0013 and stale recovery instructions | Preserve objects, inspect exact deltas, independent review before admission; no wholesale merge or old GO |
| Composite credential/allocation FKs and root metadata drift | Audit real rows, quarantine invalid proof, Billing0012 prerequisite, root reserves new migration numbers/generates real complete metadata; canonical0000–0011 immutable |
| Producer signatures differ from historical ports | Source+type+same-AppTx integration tests, explicit owner export and blocked reason; no nested transaction/SQL shim |
| Temporary review retention can leak | Slice3 reference promotion/release/CAS+durable cleanup and native expiry/confirm tests mandatory |
| Exactly-once remote delivery impossible in ambiguous timeout | Marker+stable operation+lookup-only unknown, no generic reset, explicit new-placement duplicate warning |
| Shared UI concurrent edits and competing settings authority | Function-region ownership/thin imports, one canonical Publishing policy bridge, final merged browser review |
| Native/browser setup or provider credentials missing | Mark unrun/blocked, never call mock success live proof; do not migrate production or trigger paid/social effects |
| Next/Clerk framework and route collisions | Re-read AGENTS/local installed guides, route-inventory/typegen/build and real authenticated browser gate |

## Plan closure evidence checklist

- [ ] Future source pin/producer contracts and file owners agreed (execution dependency, not done here).
- [ ] Future migrations/native/provider/browser tests actually run on exact reviewed code (not done here).
- [ ] Current planning PRD independent PASS, spec independent PASS after S1 correction.
- [ ] Current implementation plan independent full round with zero unresolved, then final PRD/spec/plan consistency and exact hashes.

Only the last two planning items are eligible to close in this assignment. Stop after plan/consistency closure and publication of planning artifacts; no implementation follows automatically.
