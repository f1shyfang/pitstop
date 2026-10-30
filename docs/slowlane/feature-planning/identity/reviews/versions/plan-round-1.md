# Identity — implementation plan

Planning-only deliverable, not implementation authorization. Authoring began only after independent PRD and specification gates closed. Stop this assignment after independent plan/consistency closure. No code, tests against live services, migrations, deployment, messages or provider sends are performed here. A future implementation assignment must explicitly authorize its work.

## Reviewed inputs and baseline

- PRD SHA-256 `97880eed78f2fce6ace4f69c87089ba15f21b91b737a9e584cada72fd5888d8a`; independent reviewer `/root/identity_prd_review`, round2 zero findings.
- Specification SHA-256 `1f3cd41bd7e175d54c8c4c509389f66edf2385954fbdb4a441f82744239555cb`; independent reviewer `/root/identity_spec_review`, round2 zero findings.
- Source main `61486fb99e470f2a72a39458cdc6be040989d7d4`; recovery `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`. Exact ancestry and old-vs-current evidence in coverage.md and backlog-evidence.md (#2/#1).
- Dedicated planning branch `MichaelF/identity-planning-20261026`, based on main. Future branches must also start MichaelF/; do not reuse or reset an implementation lane. Preserve all other owners' edits/branches/chats and retained recovery trees.

The slices below describe future work. Existing reviewed source is an adoption candidate, never an instruction to rewrite completed work or count historical tests as current passes. Each slice ends with meaningful isolated verification, independently reviewed source changes at an exact commit, and a disposition record. Do not advance an affected integration dependency by substituting a passing mock.

## Dependency and ownership rules

Identity owns modules/identity and api/identity, shared actor/workspace/database/API/audit/service foundation, provider/api-fetch, invitation acceptance page, and only shell selector/auth plus Settings Account/Workspaces/Members/Activity/Language/Notifications. Root composition owner allocates concurrent shared-file slots for layout, app.tsx, settings.tsx, lib/db/schema.ts, packages/env, drizzle config and metadata before future editing. Prefer extracted identity client components and surgical seams; never copy full recovery shell/settings whose imports drag unfinished Brand/Billing/Planning/Creative into main.

Ten workstreams retain program ownership. Separate Brand Kit #17 and LinkedIn Outbound #23 own their features and only consume identity contracts. Billing workspace-cap policy is future; current identity create is allowed without the fixture cap. Publishing owns credential vault, Performance attribution, Creative/Planning post defaults and Relay, Advertising paid connections, Provisioning supplied accounts. No implementation task is sent to those owners by this planning document. Contract discrepancies become explicit proposed amendments and independent re-review, not duplicate auth or fake integration.

Dependency order: slice0 -> 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7. Safe read-only analysis may run concurrently, but migration/shared-file composition has one writer. Slice5 delivery requires slice4 invitation state and slice1 trusted service/API foundation; slice6 preferences/activity can be prepared after slice3 but final integration follows slice5. No estimates imply these gates have already passed.

## Slice 0 — Pin and reconcile the existing implementation

Affected evidence/interfaces: coverage.md, backlog-evidence.md, recovery received identity and latest verification/draft-integration, shared-contracts, identity/contracts, ui-ownership, canonical migration/journal inventories. No runtime edit in this slice.

1. Re-read current refs and AGENTS; record published source and recovery SHA. Compare to exact planning pins. If drift changes contracts/acceptance, amend and independently review affected planning documents before implementation.
2. Produce a file-level adoption matrix: main fixture/missing code -> reviewed identity runtime 11a169d; same-AppTx/audit source 95d1a2b and native test684ed34; create UI1872ca5; request scope a2b09a857e7d58ed3b5f8afa7b432a9504ab04f4 and branch111a85d. Inspect actual files, distinguish code from reports, do not restore the older dc38a64 parse defect.
3. Identify all imported shared dependencies and identity-owned hunks before adopting. No broad merge of unreviewed domain heads or full recovery tree. Root allocates shared slots and migration/journal responsibility. Verify safe isolated DB setup/config without printing secrets; production Neon config cannot be the test target.
4. Explicitly inventory gaps from this spec relative to actual source: replay after removal422; GET /me DTO preservation; request status/already-aborted signal handling; owner invitation read contract; create email throttle; capability-bound terminal delivery; real signed-in menu-overlap recovery. If source already satisfies one, keep it and prove it, do not rewrite it.

Acceptance: R12/R13, S1/S3 satisfied by exact diff/dependency/ownership/isolation records. Block if reviewed source/dependency objects unavailable, no safe DB or shared ownership for required change. Lack of live provider config blocks provider proof, not read-only/source work. No implementation begins merely because historical program says GO.

## Slice 1 — Authenticated account and secure API foundation

Exact affected paths (apps/web unless stated): src/lib/db/{index,schema}.ts; lib/auth/{actor,workspace}.ts; lib/api/{contracts,errors,route,validation}.ts; lib/audit.ts; lib/jobs/service.ts; modules/identity/domain/{ids,prefs,cursor}.ts; modules/users/infrastructure/{schema,database,drizzle-user-repository}.ts; users presentation handler/application and lib/composition-root.ts only as required to retire old HTTP behavior; app/api/users/route.ts; app/api/identity/{bootstrap,me}/route.ts; modules/identity/application/core.ts; packages/env/src/{server,server-env}.ts and safe .env.example docs.

Adopt reviewed foundation with its tests; keep secure single DB client and derived AppTx. Provision subject-bound actor preserving null/unclaimed legacy rows and optional email; never email-upsert. Guard all identity API paths; auth middleware is not authorization. Implement/verify bounded streaming JSON, origin/media/no-store/errors. Preserve GET /me `{actor,selectedWorkspaceId,preferenceVersion}`; PATCH prefs response remains different as specified. Retire arbitrary-email users POST after caller search/auth/origin with410. Bootstrap can initialize without workspace. Same-AppTx service/audit exports must preserve callback/rollback and runtime capability branding; no provider effects here.

Migration gate: if starting main, integrate canonical reviewed 0002_identity_foundation.sql with honest ordered metadata only after schema parity review. If intake already includes it, verify and never reapply/renumber. Preserve0000–0011; root allocates follow-up number if constraints/columns need correction, no use of reserved0013. Test preserved users and actual SQL-only constraints. Do not silently fake a snapshot.

Acceptance checks/tests: actor subject concurrency with identical-email legacy fixture; no-email/email-change/forged-subject; signed-out401/legacy410; bounded body without Content-Length; origin403/media415/oversize413; standard safe headers/errors. GET /me -> settings client version -> preference PATCH contract test. Real PostgreSQL native test684ed34 for service purpose/forged capability/owner recomputation/supplied-AppTx rollback/audit UUID; generic unit tests `lib/{audit,jobs/service,auth/workspace}.test.ts`. Migration upgrade from0001 and recovery-equivalent schema. A native skip is a blocked result. Trace R1,R11,R12; S2–S5.

## Slice 2 — Account UI and actor-safe workspace bootstrap

Paths: src/components/providers/{workspace-provider.tsx,workspace-fence.ts,workspace-fence.test.ts}; lib/client/{api-fetch.ts,api-fetch.test.tsx}; modules/identity/client/settings.tsx account/bootstrap portions; components/fastlane/app.tsx shell auth/selector seams; app/layout.tsx; account settings seam in fastlane/settings.tsx. Home/Relay/sidebar credits excluded.

Bind supported Clerk profile/security and both signout entries. Remove fixed identity/session/password claims and local profile mutations. Implement current/last-known/null display, provider unavailable/retry and truthful capability handling. Provider waits for Clerk loaded and keys actor state; clears/increments generation synchronously on signout/subject change/access loss. Preserve stable per-hook requestScope cleanup fix, add target status comparison/already-aborted signal behavior if needed. Ensure stale rejected/fulfilled responses and mutation toasts cannot appear after context change. No raw actor/workspace profile storage. Include keyboard labels/focus/errors and narrow screens.

Acceptance: deferred promises with fetch ignoring AbortSignal prove A cannot publish to B/second user; child-effect request survives harmless parent render; switching/unmount abort actual old scope;401 clears,403/404 refresh,409 preserves draft. Real signout failure shows failure without tenant data restoration. Existing provider-mocked harness `node apps/web/test-harness/identity-provider-browser.mjs` is supplemental; later controlled real Clerk journey is separate. Trace R2,R4,R5,R11; S2/S8.

## Slice 3 — Persistent workspace and member administration

Paths: modules/identity/application/{core,workspaces}.ts; infrastructure/schema.ts; api/identity/workspaces/route.ts and [workspaceId]/{route,members/route,members/[userId]/route,leave/route,transfer/route}.ts; actor preferences route/application; identity client workspace/member portions; shell selector and Workspaces/Members assigned seams. Include existing create UI styling hunk from1872ca5 only with root ownership.

Wire list/empty/first+additional create, operation UUID replay and payload conflict, owner rename/version, selection CAS/off-page/fallback, roster paging, remove/leave/transfer confirmations. Role derives current owner pointer; every write uses workspace lock and supplied tx; no duplicate membership/owner. Do not copy Brand/Planning/Billing app imports from full recovery. Ignore fixture storage keys; preserve device theme.

Acceptance: reload persists; duplicate names distinct IDs; same operation key one workspace+audit; stale version409; lost selection deterministic earliest join/UUID;>100 workspaces retains selected off-page and loads further pages; roster microsecond page2. Two native connections with deterministic barriers exercise transfer/remove/create/selection races and one active owner at commit. API+rendered owner/member matrix, confirmed no-op semantics and no tenant leak. Real signed-in pointer/keyboard first/additional create desktop/mobile (including open account menu) is release-required;1872ca5 synthetic geometry is not enough. Trace R3–R6,R11; S3–S5/S8.

## Slice 4 — Invitation consent from owner list to accepted membership

Paths: modules/identity/application/invitations.ts; infrastructure/{invitation-token.ts,invitations-lifecycle.test.ts,invitation-token.test.ts}; api/identity/workspaces/[workspaceId]/invitations and [invitationId]/{revoke,resend}/route.ts; api/identity/invitations/accept/route.ts; app/invitations/accept/page.tsx; identity client invitation form/list/consent components; shared headers/layout only explicit allocated seams.

Expose owner-only paginated InvitationDto list/details, no extra detail API needed. Enforce member/foreign/preacceptance denials; create explicit member invitations without existence disclosure. Strict keyring/HMAC/hash/link handling; missing signing fails before commit. Create/dedupe/expiry/revoke/resend throttle under workspace lock. 20 new invitations/owner/workspace/hour; resend60s/max5 attempts/rolling24h; pending active attempt prevents duplicate enqueue. Unknown resend warns and confirms duplicate risk. Fresh verified Clerk email plus explicit consent; no direct add. Tighten inactive accepted replay HTTP422/no workspace details, update existing client/tests atomically (current recovery may return membershipActive false). Accepted replay active remains neutral; removal never undone.

Acceptance: all R7 cases including owner page2/wrong role, known active no-op, wrong/unverified email/new+existing account, exact14day boundary, accept/revoke/expiry/transfer races, same/different actor replay and removal/rejoin. Key rotation/missing config/tampered hash; no token DB/log/audit/owner DTO. Dedicated page clears fragment before invitation auth UI initialization where practical, allows required Clerk scripts only, preserves in-memory consent; rendered sign-in/up/redirect/reopen fallback and outgoing URL/metadata leak checks. No real email sent in ordinary tests. Trace R6–R8,R11; S5/S6.

## Slice 5 — Durable invitation delivery and truthful recovery

Paths: modules/identity/application/run-deliveries.ts; infrastructure/{clerk-invitation-adapter.ts,clerk-invitation-adapter.test.ts,invitations-lifecycle.test.ts,native-postgres.integration.test.ts}; lib/jobs/service.ts and tests; app/api/internal/jobs/identity-invitations/run/route.ts; cli/identity-deliver-invitations.ts and test; package scripts/safe config documentation; identity owner delivery-status UI.

Adopt existing durable attempts/runner rather than process-lifetime delivery. Require genuine exact-purpose service capability, persisted IDs/current owner under supplied AppTx before claim, lease token30s, budget20s/limit25, timeout10s. Separate expired-started recovery scan before disabled queued attempts. Commit before provider call, no network locks; actual Clerk adapter gated by verified configuration. Reconcile outcome with genuine capability and persisted immutable attempt/lease, allow terminal-only settlement after revocation, latest sequence aggregate only. Unknown no blind retry; stale/forged/wrong-purpose results rejected. No membership/expiry/owner change from delivery. Document scheduler unconfigured state, no schedule creation here.

Acceptance: transport tests mock network and distinguish definite4xx failed vs timeout/5xx/malformed unknown; configured false/no send; no signing secret leakage. Native two-runner claim exclusivity/workspace lock skip/restart/lease expiry/starvation/budget/late-result/idempotency; owner removed/demoted before dispatch denied, after-start outcome settles without new send; revoke/expiry not resurrected; old sequence cannot overwrite newer. UI never says inbox delivered, queued/unavailable/unknown accurate. Later live adapter verification requires explicit future authorization and controlled owned recipients, currently not run/authorized. Trace R8/R12; S6/S7/S9.

## Slice 6 — Preferences and real identity activity

Paths: modules/identity/application/preferences.ts and workspace audit read; infrastructure/schema.ts constraint parity only with root; api/identity/me/preferences/route.ts; api/identity/workspaces/[workspaceId]/{preferences,audit}/route.ts; lib/audit registered identity preference action; identity client Account timezone/region, Language, Notifications, Activity; settings.tsx only assigned seams.

Persist supported actor timezone/region; existing16 languages; owner workspace email defaults vs member personal notification flags. Strict versions and mixed-field all-or-nothing auth, defaults/rejoin cleanup. Saving intent never sends or requests browser permission. Activity shows safe identity-prefixed actual events/current display label/server time/details and stable pagination; remove fake business events/unsupported filters/forever claims. Classic/deletion within Account unavailable; attribution and other unassigned controls remain explicit owning-domain handoff.

Acceptance: actor/workspace/member separation, wrong role/mixed payload rollback, default/CAS/rejoin tests, field-name-only audit and real receipt rollback; no email/token metadata. Native microsecond page2 no gaps/duplicates from precision loss, unauthorized empty list404. Rendered loading/empty/error/unavailable/conflict/readiness, announced save errors and focus; list only own identity events. Trace R9–R11/R13; S3–S5/S8.

## Slice 7 — Integrated contracts, migration parity and acceptance evidence

Exact interfaces checked: requireActor, withWorkspaceMutation/requireWorkspaceInTransaction, same-AppTx service helper, audit returning UUID, getWorkspacePreferences, envelope/Page DTOs, provider/useWorkspaceApi. Representative consumers in brand/creative/planning/billing/publishing/performance are read-only conformance checks or root-owned integration changes, not identity-owned feature edits. Separate Brand Kit/LinkedIn owners must bind these actual exports; no feature implementation imported here.

1. Verify all assigned UI entry points wired to production composition, not endpoint-only completion. Scan identity regions for fixture keys/identities, fake “saved/sent” assertions and accidental adjacent source changes.
2. Root reconciles canonical SQL vs actual typed schema/Drizzle journal/snapshots; inspect generator output for dropped deferred/composite constraints, duplicate declarations and missing table exports. Preserve0000–0011; Billing0012 and Publishing0013 remain their owners. Test migration from clean0001 and already-integrated baseline separately on isolated native PostgreSQL.
3. Meaningful focused suites first, then repo checks once per final source: `pnpm --filter @repo/web typecheck`; `pnpm --filter @repo/web exec vitest run src/modules/identity src/lib/auth/workspace.test.ts src/lib/jobs/service.test.ts src/lib/audit.test.ts src/lib/client/api-fetch.test.tsx --maxWorkers=1 --fileParallelism=false`; full `pnpm --filter @repo/web exec vitest run --maxWorkers=1 --fileParallelism=false`; repo lint and build scripts from actual package.json. Do not fabricate unavailable tests on main; adopt reviewed tests with source then run. Native uses explicitly verified TEST_DATABASE_URL_UNPOOLED and actual postgres.js/Drizzle queries, including arrays/Date/JSON and concurrency barriers. Heavy suites serialized; skips/timeouts are not passes. No production URL/secret output.
4. Provider-mocked rendered harness then independently authorized controlled Clerk development actor/profile/signout/consent and first/additional workspace browser journeys. Native and real browser must use owned isolated fixtures, exact cleanup, no unrelated recipients, no real outreach. Live invitation delivery/scheduler proof requires separate future authorization; delivery acceptance remains blocked until proof, UI stays unavailable otherwise. Existing historical534 passes/69 skips cannot substitute.
5. Record exact final commit, source/contract pins, commands, results/failures/skips, safe environment attestation, browser widths, reviewer report and open release blockers. Independent source reviewer separate from implementation author closes actual changes; owning root performs integrated acceptance. Rollout, production migration and provider activation remain separately authorized future work. Disable affected entry points/runner for recovery while preserving data/audit; never restore fixture identity.

Acceptance: every R1–R13 row has evidence or explicit RELEASE BLOCKED. Domain completion is not claimed with unrun native/browser/provider gates. Documentation assumptions do not silently become successful runtime results.

## Acceptance and risk map

| PRD | Ordered slices | Principal integration risk / required check |
|---|---|---|
| R1 | 0,1,7 | Legacy email linkage or insecure users POST; subject concurrency/retirement tests |
| R2 | 1,2,7 | Clerk unavailable/capability mismatch; real provider security/signout evidence |
| R3 | 1,3,7 | Duplicate create/owner integrity/menu overlap; native idempotency + real pointer/keyboard |
| R4 | 2,3,7 | Preference CAS/off-page fallback/actor races |
| R5 | 1,2,3,7 | Foreign IDs, stale reads/errors/toasts, removed membership |
| R6 | 1,3,4,7 | Owner transfer/remove races and confirmed API/UI permissions |
| R7 | 1,3,4,7 | Invite consent/terminal races, owner list visibility, inactive replay DTO migration |
| R8 | 1,4,5,7 | Ambiguous email and restart/lease/starvation/late outcomes; truthful delivery gates |
| R9 | 1,3,6,7 | Mixed owner/personal fields, defaults/rejoin/CAS |
| R10 | 1,3,4,5,6,7 | Atomic audit vs state/receipt, metadata privacy/microsecond paging |
| R11 | 1–7 | Transport guards/headers, all error states/accessibility/mobile |
| R12 | 0,1,5,7 | Shared AppTx/capability compatibility, native driver and migration metadata drift |
| R13 | 0,2,3,6,7 | Shared UI ownership, accidental full recovery imports/adjacent-domain rewrite |

No unresolved design choice is delegated to “figure out during implementation.” Remaining dependencies are explicit external/acceptance gates: root shared-file/migration ownership, safe isolated DB/native setup, controlled Clerk proof and scheduler operation, cross-domain composition, future Billing creation-limit policy and deferred deletion/retention/notification consumers. Missing credentials or original cloud execution history never justify invented test success. This task produces reviewed planning and then stops.
