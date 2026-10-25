# Independent full code re-review

**Decision: CHANGES REQUIRED — one new concrete first-use regression.** Exact immutable remote `667890b91843fef896164c9f8960ea28d87c3631`, reported identical tree local `9e34894`. Fetched exact commit, extracted separate archive, inspected actual source/tests and executed focused suites without production DB/provider access or implementation edits. Prior foundation/framework/same-transaction limited approvals remain intact.

## N1 P1 — Authenticated users without a workspace cannot create their first workspace

`apps/web/src/components/fastlane/app.tsx:301-329` (ready content boundary), `WorkspaceContent` settings dispatch.

The new tenant boundary requires status=ready AND actor AND selectedWorkspace to render all content, including `/settings/workspaces` and `/settings/account`. A successful bootstrap for a new signed-in actor returns workspaces=[] and selectedWorkspace=null by design. That valid state falls into the generic identity failure/Retry branch. Retry bootstraps to the same valid null selection, so the actor cannot reach the assigned New workspace UI and cannot create the first workspace. The selector is also disabled with no memberships. This is not an external Clerk or database blocker.

Repro: sign in with newly provisioned actor with no memberships, visit `/settings/workspaces` or `/home`, bootstrap returns ready/actor/[]/null. Page shows “Workspace identity could not be loaded.” indefinitely instead of usable first-workspace creation. API creation remains possible but does not satisfy integrated UI acceptance.

Requirement: distinguish ready/no-workspace from loading/error, expose actor account and workspace list/create paths without mounting tenant business content, and show a useful empty state with create action. Keep keyed/suspended tenant subtree for selected workspaces. Add an actual Slowlane shell browser regression with zero memberships that creates the first workspace and reaches ready selected context; existing harness mostly seeds workspace A/B and misses the boundary.

## F1–F8 closure assessment

| Finding | Actual source/evidence assessment |
|---|---|
| F1 capability-safe acceptance | Source-resolved: layout effect captures and immediately scrubs fragment; memory retained; route no-referrer/noindex; Clerk modal signin; waits for bootstrap; actor/generation guard; membershipActive=false denied and canonical membership checked before success. Extended browser harness mounts acceptance and tests these transitions using mocked Clerk/fetch. Live provider behavior remains separately bounded by root evidence. |
| F2 tenant UI isolation/access loss | Original defects source-resolved: full content subtree keyed actor/workspace/generation and hidden until ready, clear-before-signout, API401 clear/403-404 refresh, focus/online reconciliation. Actual shell harness added with open A member modal held switch to B. New boundary introduces N1 above, so overall UI gate still fails. |
| F3 member language | Source-resolved: active member language control enabled; incorrect owner-only explanation removed. Harness now performs member language save and checks owner-only mixed fields denied. |
| F4 shared preference version | Source-resolved: profile saves guard actor/generation and update provider preference version; immediate selection regression added. Stale actor profile completion is rejected. |
| F5 invitation pagination | Source-resolved: cursor load-more control, paging/loading/error and ID deduplication. Harness26-invitation second-page action added. |
| F6 shared UI ownership | Source-resolved: baseline Billing sidebar indicators and Performance privacy subsection restored. Their original fixture behavior remains other-domain integration responsibility, not claimed Identity completion. |
| F7 meaningful service/race tests | Substantially addressed: real PGlite create/accept/revoke/replay/expiry helpers; native independent-client accept vs revoke and multiworker lease/newer resend/late result/initiating owner removal tests use production helpers, not copied application SQL. Root additionally reports real Clerk TEST/native E2E on earlier integrated snapshot. Latest7-native-test execution and final shared authorization/removal race remain root verification items; none is asserted passed here. |
| F8 invitation DB invariants | Source-resolved: explicit single createdAt and expiry14*24h later; SQL plus schema/snapshot checks exact14day relation and pending/accepted/revoked/expired actor/timestamp consistency. Invalid terminal states tested. Supported server-time contract is UTC; no speculative DST blocker is added. |

No repeat finding for the already fixed CLI conditional server-only runtime/closeDb, native isolated bootstrap fixture/pre0002 legacy row, or nonblocking recovery/progress scheduling. Shared same-transaction export remains source-acceptable.

## Independent execution

From immutable archive, with shared installed dependencies:

`node node_modules/vitest/vitest.mjs run src/modules/identity/infrastructure/invitations-lifecycle.test.ts src/modules/identity/infrastructure/pglite-migrations.test.ts src/lib/auth/workspace.test.ts --pool=threads --maxWorkers=1`

**PASS:3 files,14 tests,8.61s.** This validates actual local SQL-engine and application helpers including trusted verified secondary-email acceptance, wrong-address rejection, replay after removal, expiry persistence, constraints and same-tx auth. It is supplemental PGlite evidence, not native multi-connection proof. Reviewer did not run against production, use live credentials, send invitation email or independently run latest native suite.

## Remaining evidence boundaries

Root reports four controlled Clerk TEST/native journeys passed on `bc186d0` plus shared export: owner bootstrap/create/select/rename/language reload/signout401; foreign actor404; verified invitation acceptance/member owner-denial/removal404. This is root-reported evidence on an earlier snapshot, not latest candidate results. Latest native7 suite is pending root execution, and root is adding final shared fence/removal race; merge those results accurately before completion.

Extended browser harness now renders actual production shell/settings/acceptance with mocked Clerk/fetch; source assertions cover more meaningful transitions. Its prior screenshots used isolated custom styling, so they do not prove actual Next shell CSS/layout. Writer is refining harness CSS/visual evidence separately. No design acceptance is inferred from unstyled screenshots. Live invitation email delivery and production scheduler remain separately disclosed configuration/acceptance limits.

Fix N1 and rerun actual zero-workspace first-create shell path plus affected checks. Re-review the new immutable source before final Identity PASS; do not block the other nine domains from consuming the accepted shared foundation.
