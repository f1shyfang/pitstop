# Independent full identity code review

**Decision: CHANGES REQUIRED.** Snapshot local `bdec6c0` (includes `85098e7`), coordinator reports identical tree remote `56194fa42150b5d4c9310c57f9cc664806b93f32`. Immutable archive inspected separately. Requested reviewer GPT-6.1 Sol medium; underlying runtime not independently inspectable. No implementation edits, DB access, provider sends or production effects. This is full assigned scope review, not a partial foundation approval. Shared foundation remains usable by dependent domains, but Identity completion gate does not pass.

## Findings

### F1 P1 — Invitation landing page does not implement capability-safe signed-out acceptance

`apps/web/src/modules/identity/client/settings.tsx:1123-1149`; `apps/web/src/app/invitations/accept/page.tsx:1`.

The fragment capability is read but left in address/history until a successful POST and bootstrap. Opening, waiting, failing acceptance, or signing in elsewhere retains it indefinitely. Approved design requires immediate history.replaceState after capture, in-memory-only retention and no-referrer landing policy; page supplies no referrer metadata/header. Signed-out recipients receive an Accept button that sends401 and no Clerk in-page sign-in action. New recipients cannot complete the intended workflow from this page without finding some other sign-in entry. The page also ignores acceptance outcome/membershipActive: replay after removal yields successful API response with membershipActive=false but UI says workspace access is ready.

Requirement: capture and immediately clear fragment, enforce route no-referrer policy, offer supported in-page Clerk signin while preserving memory, wait for proper authenticated bootstrap, fence acceptance completion by actor, and render actual outcome/access state. Verify opening/token scrub before any action, signed-out signin, bootstrap timing, wrong/unverified/secondary email, revoked/expired, and removed-member replay. Browser harness never mounts InvitationAcceptance, so reported all-identity coverage excludes this critical flow.

### F2 P1 — Tenant UI is not keyed/suspended and access-loss responses do not clear it

`apps/web/src/components/fastlane/app.tsx:279-299`; `apps/web/src/lib/client/api-fetch.ts:99-126`; `apps/web/src/modules/identity/client/settings.tsx:378,642` (member confirmation/local state).

Provider generation fencing protects individual fetch completions, but shell always renders existing descendants with no actor/workspace/generation key and no ready-state boundary. Existing component state survives actor/workspace changes. Repro: open member management modal in A, sign out or select B; confirm still contains A member name/email and remains rendered, because it has no context reset. Roster/activity/loaded preferences also render old state until passive effects clear them. Both shell and account signout clear only after awaited provider signout instead of immediately. API401/404/403 are rethrown without clearing identity/refreshing membership or role; provider has no focus/reconnect membership refresh. A removed member can retain loaded roster/owner actions indefinitely after denial.

Requirement: synchronously hide/reset tenant descendants and modals on context invalidation, key domain content by authoritative actor/workspace/generation, clear local context at signout start, suppress stale errors/toasts, and implement contracted401 clear/404 access-loss/403 role-refresh plus focus/reconnect reconciliation. Keep server authorization authoritative. Test actual shell and settings with an open A modal, delayed writes/errors, B switch/signout, and committed member removal; current harness validates Provider/hook request rejection but omits shell and this retained local-state case.

### F3 P2 — Language UI denies authorized members and harness asserts the wrong policy

`apps/web/src/modules/identity/client/settings.tsx:774-790`; `apps/web/test-harness/identity-provider-browser.mjs:615-618`.

API correctly allows member language writes, but UI says owner-only and disables Language unless owner. Harness asserts isDisabled after owner transfer; PASS therefore proves incorrect behavior. Approved PRD/spec/contracts allow any active member to change writing language.

Requirement: enable language for active members, preserve owner-only notification controls, replace the harness assertion with an actual member PATCH/persistence check and verify denied mixed owner-only field requests.

### F4 P2 — Account preference saves leave the shared selection version stale

`apps/web/src/modules/identity/client/settings.tsx:1038-1053`; `apps/web/src/components/providers/workspace-provider.tsx` selectWorkspace body using before.preferenceVersion.

Profile timezone/region PATCH increments actor preference DB version but updates only component-local version. Provider.preferenceVersion remains old. Repro: save timezone then switch workspace; selection sends old version, server409, provider refreshes and user receives failure even though no competing writer exists. Profile save also uses raw apiFetch without actor/generation completion guard, so a delayed previous actor completion can update current local state.

Requirement: synchronize authoritative actor preference result into provider or refresh canonically after success, fence actor-scoped requests/completions, and reload current versions on actual409 conflicts. Test profile save followed immediately by switch without manual refresh, plus delayed profile write across actor changes. Harness saves profile then follows other paths and does not check this dependency.

### F5 P2 — Invitation pagination is not connected to UI

`apps/web/src/modules/identity/client/settings.tsx:376,568-650`.

Invitations use the default25 page API and hook has cursor/loadMore, but the owner invitation section never renders load-more control. With26+ invitations, older pending invitations disappear from owner management and cannot be revoked/resend through assigned UI. Roster/activity do expose pagination.

Requirement: connect invitation cursor/loadMore with loading/error handling and deduplication. Test at least26 invitations including pending rows on later pages and actions on them.

### F6 P2 — Unassigned shared UI regions were changed

`apps/web/src/components/fastlane/app.tsx:258-263`; `apps/web/src/components/fastlane/settings.tsx` Account replacement around395.

Diff removes sidebar credit/shared-plan indicators owned by Billing, and removes the existing attribution privacy subsection owned by Performance. Root UI ownership and implementation plan explicitly exclude sidebar credits and require attribution privacy remain untouched. Identity may replace actor identity, but these unrelated surfaces cannot silently disappear from another domain's integration base.

Requirement: coordinate narrow root-approved handoffs/restoration with owning domains, preserving assigned boundaries; record an explicit root scope amendment if removal is intentional. Do not reintroduce false fixture success or claim real billing/privacy implementation.

### F7 P1 — Required invitation, ownership and worker race regression evidence is missing

`apps/web/src/modules/identity/infrastructure/native-postgres.integration.test.ts:106,126,145,197,279`; `pglite-migrations.test.ts` test list; `test-harness/identity-provider-entry.tsx:10-16`.

Native suite now meaningfully tests production workspace creation/replay, bootstrap preference contention and busy-worker progress on independent connections; this is an improvement. It still has no production acceptInvitation/revoke/transfer/remove/leave integration or race tests, and no actual concurrent worker claim, owner loss during send, expired lease+late evidence/newer resend aggregate test. PGlite tests constraints and a few sequential production helpers but cannot supply native multi-connection proof. No acceptance flow appears in browser harness; its language policy assertion is reversed. Passing existing suites cannot substantiate full reviewed acceptance criteria.

Requirement: add deterministic injected Clerk + real postgres.js/Drizzle application-service tests for subject provisioning/legacy collision; accept vs revoke/expiry, same/other actor replay and removal after acceptance; ownership transfer vs removal/leave; two-worker claim/lease/owner-loss/late completion and audit rollback; wrong-workspace IDs. Coordinate real connections with held locks/gates rather than copied SQL. Keep live Clerk separate/unverified. This is authorized deterministic implementation scope, not blocked by missing live credentials.

### F8 P2 — Migration omits approved invitation consistency constraints

`apps/web/drizzle/0002_identity_foundation.sql:149-160`; `apps/web/src/modules/identity/infrastructure/schema.ts:127-160`.

SQL checks status enum but not exact14-day created/expires relationship or terminal accepted-user/timestamp/revoked timestamp consistency promised by spec. Accepted invitation with null accepted actor/time and arbitrary expiry is currently permitted; tests exercise invalid status only. Creation uses application now for expires while created_at defaults to DB transaction start, so even normal path is not exactly created+14days.

Requirement: establish one server creation instant, persist expiry exactly14days later and add reviewed consistency checks with explicit schema-ledger documentation and migration tests for malformed terminal states/boundary expiry. Preserve legacy rows and owner deferred FK. This does not authorize production migration.

## Prior review closure

The three review3 backend issues are source-resolved: CLI now uses node --conditions=react-server --import tsx with direct server-only dependency and closeDb finally; native bootstrap actor isolated and one valid legacy row exists before0002; runner uses nonblocking workspace acquisition for recovery/unavailable paths and prioritizes recovery, skips busy workspaces and replenishes candidates. Added native busy test and PGlite repeated-limit1 tests directly address prior regressions. No repeat finding is raised for those fixes.

The broader original foundation fixes remain present: runtime capability and purpose check, exact bearer bounds, lazy verified remote TLS env validation with approved delivery config, subject-only actor mapping, operation replay/current membership, roster same-query authorization, selected summary outside first page and version repair, member language API, streaming JSON/body bounds, static audit domain registry with UUID/integer/enum/fields and exact metadata, and tuple pagination. The remaining failures are full UI/security/test completeness noted above.

## Evidence and limits

Read approved PRD/spec/contracts/plan, latest remote program/UI ownership during preparation, immutable diffs and actual backend/UI/harness sources. Independently viewed mobile screenshot `/workspace/scratch/7d1c383ce568/identity-provider-browser-mobile.png`: legible fixture-only layout, also visibly confirms member language owner-only defect. Screenshot is a standalone harness with custom CSS/mocked Clerk/fetch, not a running Next shell or live Clerk session. Harness imports production Provider/hook/settings components but omits Slowlane shell, acceptance page and real UserProfile (mock placeholder). Root reports desktop/mobile harness and focused checks passed; reviewer did not rerun them or claim native results. Root nativePG18/full checks are running separately against exact published snapshot.

No live Clerk invitation/profile/security verification, deployed scheduler or production migration is claimed. Missing live credentials are acceptable disclosed external limits; they do not excuse the deterministic flows and tests in findings above. Re-review fixes on a new immutable full snapshot before marking Identity complete. Downstream foundation consumers may proceed while these Identity-domain findings are resolved.
