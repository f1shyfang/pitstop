# Campaign Strategy & Planning implementation plan

Status: draft for independent plan review. PRD full round3 and technical specification full round2 passed. This assignment stops after reviewed planning artifacts; the steps below describe future work and confer no implementation, deployment, migration or external-effect authority. Source pins/access: SOURCE.md; product/design authority: PRD.md and technical-spec.md.

## Preconditions and ownership

Future implementer first reads repository AGENTS and installed Next.js16 guides, current branch state and all owner contracts. Start a fresh MichaelF/ branch from an explicitly reconciled candidate; never reuse MichaelF/slowlane-planning or this documentation branch as an implementation lane without separate authorization. Preserve concurrent/unrelated edits. Every package below requires independent source review/fix/re-review and its listed checks before admission; historical review counts do not apply to a new candidate.

Planning owns modules/planning, app/api/planning and assigned function regions only: fastlane/strategy.tsx Strategy/Planner, fastlane/app.tsx Home/Composer/Thread/PaceDial, fastlane/settings.tsx Agent/PostChoices/PostLabels. Publishing owns modules/publishing/client/calendar-client.tsx and Calendar function; Identity owns shell/auth/shared DB/preferences; Billing owns credits/settlement authority. Changes in another owner's module are a producer-owned dependency, not permission for a Planning writer to edit it. No implementation writer is launched by this assignment.

| Dependency | Required deliverable before dependent slice may pass | Missing behavior |
|---|---|---|
| Identity | Actual actor/workspace AppTx fence, member/owner mapping, streamed body guards, generation-aware client; actor-zone authoritative DTO/accessor | Provider-independent protected persistence unavailable if foundation absent; calendar dates unavailable if invalid zone |
| Root migration owner | New Planning forward number after existing0012 Billing/0013 Publishing, exact Identity text/UUID key strategy, schema exports/journal/snapshot registration | No guessed number or rewritten0005; DB slice blocked |
| Intelligence | Supplied-AppTx audience CRUD/active/version/current owner checks | Owner audience edit unavailable; manual campaign can save partial choices, review blocked |
| Publishing/Advertising | Supplied-AppTx account readiness/version; agreed cross-domain lock order | Partial draft allowed, review/approval unavailable |
| Publishing | requireCampaign consumer contract and dated month projection, CalendarClient integration | No synthetic dates or scheduled-state success; undated review queue retained |
| Billing | Real Planning entitlement/reserve/evidence/capture/release/unknown and revoked terminal contract | Durable chat persistence available; billable dispatch unavailable |
| Creative/Brand | Authorized completed media and versioned minimized brand summary | Disable attachments/media execution; no Brand Kit scope expansion |
| Performance | Existing supplied-AppTx recommendation producer/adapter and HomeSummary | No invented recommendations/metrics; safe unavailable summary |
| Privacy/Identity/Billing owners | Ratified retention defaults and erasure handling for unresolved financial outcomes | No production provider activation or erasure claims |

## Slice 0 — reconcile published sources and establish a candidate

Read main61486fb99e470f2a72a39458cdc6be040989d7d4 UI, recoverya5c241ceba6356bc995dfdf9f15e3477ca0f8390, lane handofffc38df12f8e94416da28f250dd8c30e0ff82cdc0/runtime4beeec16f079be8192dae406afc4a1ef4df40449, recovery manifest and root corrective branch. Refresh moving refs at execution time and record full hashes. Compare exact Planning files rather than wholesale merging unreviewed domain heads. Audit D5 receipt completion and narrow Relay corrections; retain existing supplied-AppTx accept-recommendation.ts and root driver/schema fixtures. Recover3989895 only if exact object can be inspected, split and independently reviewed; memory-only drafts are not delivered code.

Affected interfaces/modules: existing infrastructure/{identity-runtime,relay-runtime,postgres-repository,postgres-relay-store,planning-sql-connection,schema}.ts, application/{relay-worker,accept-recommendation}.ts and their tests. Deliver a source-delta/admission ledger mapping each accepted hunk to review/test pin. Do not change historical evidence documents to imply new passes.

Acceptance: docs/source status is truthful, owned files and dependency versions pinned, current missing integrations independently confirmed. Check `git diff --name-status` for accidental shared files. Run existing narrow D5/Relay tests only after dependency install on a verified environment; any failure becomes a tracked baseline finding, never discarded. This slice does not make the runtime complete.

## Slice 1 — safe manual objective/campaign journey and schema foundation

Extend domain/contracts.ts/model.ts and infrastructure/{schema,postgres-repository,settings-repository,identity-runtime,planning-sql-connection}.ts; presentation/http.ts; client/{api,path}.ts. Keep AppRouter `[...segments]/route.ts` thin. Add proposed infrastructure/admission-repository.ts for atomic rate buckets and max-active query, using supplied AppTx. Add root-allocated forward SQL, schema exports and journal via owner integration; inventory all20 existing0005 tables plus new rate/cursor tables, direct Identity FKs, composite child refs, bounds and indexes. Do not recreate existing data/tables. Preflight orphans/types; explicitly quarantine/report invalid rows before constraints validate. No fabricated parents, destructive backfill or0005 rewrite.

Bind read membership+lookup and mutation workspace fence. Strict16KiB streamed JSON guards, codepoint/UTF-8 validation, exact shared envelope and errors, UUID key+payload hash, full-result receipt replay and success audit once. Tighten owner roles for audience/policy at route and transactional layer. Preserve objective snapshot semantics and partial campaign saves.

Wire Strategy campaign list/create/resume, global objective editing and Home goal using existing controls. Save one stable campaign with every field/step; CAS conflict preserves input. No external prerequisite needed merely to save incomplete manual draft.

Checks: existing domain/contracts.test.ts, planning-sql-connection-unit.test.ts, postgres-repository.test.ts plus new admission-repository.test.ts; native postgres.integration.test.ts extension for two-workspace scoped refs, exact replay/hash mismatch/CAS, timestamp/array/JSON encoding through real driver, root FKs and migration fresh+upgrade. Add bound-routes.integration.test.ts for CSRF/body-boundary/foreign IDs and permission tightening. Browser: second-session objective/campaign reload, invalid selection save, stale workspace switch/signout. Trace C01,C03,C10,C11.

## Slice 2 — audience/angle readiness and immutable human-approved brief

Intelligence owner provides transaction-aware audience operations; extend Planning application/ports.ts and infrastructure/identity-runtime.ts adapter without parallel audience storage. Complete infrastructure/angle-repository.ts (new if recovered candidate not admitted) with normalized uniqueness/provenance/CAS/archive and tests. Use current member-angle versus owner-audience roles.

Complete application/campaign-review.ts reference port composition against actual audience and Publishing/Advertising account contracts. Root/owners agree workspace-first cross-domain lock order; no network I/O inside held transactions. Lock source receipt → campaign → sorted angles → children; save coherent snapshot/events/version/pointer atomically. Review current account/audience/angle readiness; owner exact brief approval; explicit revise copies old snapshot and invalidates approval; archive is terminal even for incomplete draft. Add server-only application/publishing-campaign-port.ts exporting a resolver/factory that conforms exactly to Publishing PlanningPort.requireCampaign(tx,context,{campaignId})->{id,revision}; verify genuine supported Publishing context and current approved brief under supplied AppTx. Do not replace it with a boolean/caller assertion.

Wire five planner steps, account loading/empty/unavailable/error states, immutable brief detail/history and explicit review/approve/revise/archive buttons. Step Confirm/Save never approves. Member sees clear owner requirement on approval. Revision does not mutate prior snapshot.

Checks: application/campaign-review.test.ts, new angle-repository.test.ts/publishing-campaign-port.test.ts, native concurrent angle edit/archive versus review/approve in both lock orders, duplicate names/normalized expansion, missing/foreign audience/account, exact approval version replay, incomplete archive, migration constraints. Bound routes test real default factory, not test-only injected success. Browser full five-step journey, second session/history, owner/member denial and disconnected-source behavior. Trace C02–C04,C10–C11. Missing owner validation keeps dependent acceptance blocked.

## Slice 3 — persistent conversations and request admission without provider effects

Extend application/ports.ts, infrastructure/{identity-runtime,postgres-repository,admission-repository}.ts, domain/contracts.ts and existing Home/Composer/Thread regions. Persist threads/title/link, ordered immutable user text/intents and request atomically; max2 active and atomic fixed-minute limits under current workspace fence. Unsupported Creative intents retain text with explicit unavailable state; attachments remain disabled until genuine completed-media authorization is bound. Home imports Performance-owned HomeSummary; PaceDial must not invent metrics.

Implement full status view pending/running/succeeded/failed/unavailable/denied/cancelled and failed OUTCOME_UNKNOWN reconciliation view; status text is not assistant output. Cursor paging/order, generation/abort fencing and safe resumption survive reload. POST/send retry uses same client key across uncertain HTTP result; new intentional request gets a new key. New thread and message dedupe remain independent operations with durable IDs.

Checks: sequence races, concurrent third request rejection, exact replay does not increment rate/count, 16KiB JSON multibyte preflight/stream cap, disabled/missing provider still saves message, pagination/stale generation/rename and protected copied links. Native and bound-route tests plus keyboard Enter/Shift+Enter and second-session thread browser journey. Trace C06,C10–C11. No live gateway call is needed for this slice.

## Slice 4 — fenced Relay execution, recovery and real Billing composition

After Billing producer contract agreement, extend application/{relay-worker,attempt-safety,runner}.ts and infrastructure/{relay-runtime,postgres-relay-store,relay-gateway}.ts. Implement actual Billing adapter in infrastructure/relay-billing-adapter.ts (new) to agreed producer exports; confirm quote/admission purpose, reserve-before-dispatch and immutable reservation/request/attempt/provider/key binding. Preserve narrow4bee settlement fixes and D5. No caller proof strings replace producer verification.

Canonical PLANNING_RELAY_GATEWAY_MODEL with legacy fallback; validate HTTPS endpoint and redirects, credential secrecy, timeout/response bytes/schema and minimized context. Do not select a vendor/key or make a live call in tests. Missing config/admission remains explicit unavailable. Current authorization is required for every new dispatch; provider result is data only.

Add narrow infrastructure/relay-terminal-workspace.ts helper and tests using genuine planning.jobs.run capability, exact live lease/fence and persisted immutable effect/reservation/evidence. It only settles existing submitted effects after initiator revocation; no new reservation/dispatch/result attachment/proposal acceptance. Outbox completion replay is once-only. Unknown retains reservation, blocks retry, supports stable-key reconciliation even when operation ID is absent; unsupported lookup remains unknown/operator alert. Known-executed malformed output cannot retry via retry endpoint; explicit separately keyed user request discloses prior outcome.

Implement new infrastructure/runner-discovery.ts against rate/cursor schema: short global cursor lock released before tenant locks; per-class budgets and rotating workspace selection; atomic claim CAS/lease60s and heartbeat; backoff capped1hour; after10 reconciliation failures alert and retain work. Per-candidate revoked/poison failures do not abort other work. Integrate existing presentation/internal-run.ts, app/api/planning/internal/run/route.ts and server-only application/runner.ts; add CLI wrapper only if existing runner entrypoint does not expose safe invocation. External scheduler provisioning is a separate operational dependency.

Checks: actual gateway transport deterministic contract tests and real Billing producer AppTx adapter integration; no production fake transport. Extend relay-worker.test.ts/postgres-relay-store.test.ts/attempt-safety.test.ts/internal-run.test.ts with crash before/after dispatch marker, response loss before operation ID, cancellation races, expired/stale lease, forged capability, foreign evidence, revoked terminal versus new-dispatch denial, capture/release duplicate/outbox rollback. New native relay-concurrency.integration.test.ts tests multiple connections/runners, cursor wrap/crash/discovery-class fairness, many revoked candidates preceding authorized other workspace, queue retry/unknown semantics. Unrun native or unavailable live proof remains blocked, never inferred from unit passes. Trace C07,C10–C12.

## Slice 5 — suggestions, proposals and existing recommendation intake

Complete current identity-runtime suggestion/proposal routes and application acceptance services using existing schema, not new parallel storage. Provider five-angle schema/result provenance, editable selection, per-index acceptance mapping, normalized-name conflict handling and result/receipt locks; proposal accepts only bounded draft fields and creates one draft. Accept under current membership, same transaction and owner-reference validation; never approval/execution.

Keep application/accept-recommendation.ts exact public acknowledgment `{acknowledgmentId,replayed}` and command/evidence/authorizationVersion bindings. Align modules/performance/infrastructure/planning-adapter.ts through its owner, preserving supplied AppTx rollback and no internal commit. Do not implement recommendation research/ranking/outbound. If a current owner API pages audiences, use scoped point lookup/agreed owner traversal rather than assume first list page contains every referenced ID.

Checks: five-suggestion malformed response, provider provenance after user edits, same-key acceptance replay, normalized collision, concurrent accept/reject and proposal stale version, rollback draft+receipt+audit, foreign/archived refs. Real producer acceptance test shares actual AppTx and verifies outer rollback; native concurrent duplicate requests return stable ack. Browser suggestion editing/acceptance, proposal creates visible draft once and never approved. Trace C02,C07,C09–C11.

## Slice 6 — preference/policy persistence and authoritative calendar integration

Extend infrastructure/settings-repository.ts, domain/preferences.ts, presentation/http.ts/identity-runtime.ts and Agent/PostChoices/PostLabels regions. Persist all enumerated controls with defaults from existing repository; test each enum/boolean/text-style set, per-place7 keys and limit1–10. Owners change autonomy policies; enable checks actual Publishing compatibility, missing account422 versus unavailable503 unchanged; disable works without live source. Update copy from main's automatic-posting promise to accurately describe persisted preferences and downstream execution checks. No scheduling job or outbox is created by settings save. Mandatory platform labels remain owner-enforced.

Identity owner exposes validated current actor timezone+preferenceVersion through existing bootstrap or supplied-AppTx accessor. Planning never creates a workspace zone field. Publishing owner supplies date-bearing source DTO/month projection and updates modules/publishing/client/calendar-client.tsx to render items/day drawer in viewer zone, Key/Library link and separate undated review queue. Coordinate thin delegation for Planning GET calendar in application/ports.ts/identity-runtime.ts; no competing Publishing schedule authority. Preserve safe source provenance/deep links, pagination, source failures and actual status distinctions. Home needs-review links to undated campaign review queue.

Checks: policy owner/member isolation, enabling unavailable leaves unchanged, disabling no source call, settings CAS/replay/audit once/reload, no publication effect; calendar month/day/local midnight/leap year/DST and UTC default, invalid persisted zone unavailable, stale month/workspace/preference completion discarded, all pages/duplicate IDs, empty versus unavailable and undated items never in date cells. Bound real projection/route and browser owner/member/settings/calendar flows. Trace C05,C08,C10–C11. Calendar dependency is Publishing-owned and must be delivered before C05 passes.

## Slice 7 — integration, migration rehearsal and release evidence

No production execution in this assignment. A later authorized implementation task must run all checks below against the exact independently reviewed integrated commit and pinned producer versions. First close retention/privacy decisions and implement Identity-coordinated erasure and safe retention cleanup; add operational metrics/audit/alerts from spec. Add test coverage for redaction, completed prompt cleanup, unresolved financial hold and eventual erasure without breaking dedupe. Feature flags for manual/readiness/dispatch/calendar remain separate, dispatch disabled until contracts/config/runner verified. Rollback disables new admission while preserving reconciliation; no destructive schema down migration.

1. Install frozen dependencies without rewriting lockfile; read installed framework guides. Run `pnpm --filter @repo/web typecheck`, `pnpm --filter @repo/web lint`, then focused domain/adapter/bound-route suites. Resolve real failures; do not relabel missing imports/tests as passes.
2. On explicitly verified disposable native PostgreSQL only, root runs fresh canonical migrations plus registered additive migration and a seeded upgrade preserving historical rows/briefs/receipts. Inspect catalog/schema parity, orphan preflight, direct/composite FKs and indexes. TEST_DATABASE_URL and optional unpooled URL must never fall back to production. Embedded passes do not prove postgres.js encoding/locks.
3. Run proposed focused suites with `pnpm --filter @repo/web exec vitest run src/modules/planning --maxWorkers=1 --fileParallelism=false`, then relevant owner contract suites and full repository sequential suite. New file names in slices are proposed, existing named files verified. Record exact commands/env-variable names (never values/secrets), full source/producer pins, pass/fail/skip/unrun counts. Root resource policy keeps heavy native/PGlite phases sequential; no killing another lane's process.
4. Run `pnpm --filter @repo/web build` in safe configured environment; no deployment. Perform authenticated two-workspace/two-session browser journeys for every C criterion, including owner-only audience/policy/approval, all planner fields, Home/thread links, preference controls, dated calendar, stale-response cleanup and denied/unavailable/unknown recovery. Use deterministic provider transport only in test composition; no paid effects or external content.
5. Independent final source review verifies actual production composition, default routes, security, migration registration and all producer versions—not just injectable unit paths. Gate release on C01–C12 evidence and a documented per-dependency status. Live-provider verification remains a separate authorized operational gate; mocks never close it. Report any unmet calendar/Billing/retention/native/browser criterion honestly.

## Final trace and risk register

| Criteria | Slices | Main risk and closure evidence |
|---|---|---|
| C01 | 1,7 | Main localStorage versus recovery DB; second-session UI proves canonical persisted objective |
| C02 | 2,5,7 | Intelligence ownership/off-branch angle draft; actual owner AppTx, provenance and isolation checks |
| C03–04 | 1,2,7 | Unavailable review factories, lock/version races; native coherent immutable snapshots and owner approval |
| C05 | 6,7 | Existing undated/device/all-days calendar; Publishing dated projection and viewer-zone browser checks |
| C06 | 3,7 | Duplicate send/order/stale workspace; actual shared client and bound routes, not fixtures |
| C07 | 4,5,7 | Billing absent, unknown external outcomes; real producer proof and deterministic crash matrix |
| C08 | 1,6,7 | Member policy escalation, misleading automatic-post copy; owner server fence and no-effect test |
| C09 | 0,5,7 | Reimplementing existing intake/ack mismatch; real supplied-AppTx rollback/concurrent replay |
| C10–11 | All | Auth/tenant/size/error loss; full route/reference matrix and keyboard/error browser flows |
| C12 | 1,4,7 | Poison queue/starvation/revoked settlement/dedupe expiry; native multi-runner/fence tests and retained unknown work |

Separate Brand Kit and LinkedIn Outbound Generator planning remain untouched; no Brand CRUD, outbound targeting, outreach, buying or publishing is introduced. Main UI is authoritative visual evidence; recovery runtime is unmerged and incomplete. This plan is an actionable design deliverable, not a claim that implementation tasks, tests, migration or launch have happened.
