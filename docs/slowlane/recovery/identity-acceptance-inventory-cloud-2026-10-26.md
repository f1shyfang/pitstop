# Identity acceptance inventory and root settings disposition proposal

Read-only source inventory completed 2026-10-26 against exact integrated pin `49c28b535e14049ac63bc78f8ab96661f5a6be15`. This document is the only authorized write for this inventory. No source edits, tests, installs, database/provider access or network actions were performed. It does not authorize an Identity successor or new Identity implementation phase.

## Decision and evidence boundary

Identity has substantial implemented foundation, API, UI and durable delivery code. A targeted native12 plus rendered-harness rerun can renew scoped evidence; it cannot establish whole-PRD acceptance. Concrete deferred-settings source mismatches, one invitation creation source counterexample, acceptance coverage gaps and live-provider criteria remain separately visible below.

The PRD has nine numbered acceptance categories, with additional product-behavior detail and the coordinator amendment. No five-pass browser receipt is treated as acceptance of all requirements or all domains.

Paths below are repository-relative. Source was inspected with `git show` at the exact pin, rather than assuming mutable checkout contents were the source authority.

## Requirement → source → tests → remaining acceptance

| Requirement | Implemented source | Existing test/evidence scope | Remaining acceptance |
|---|---|---|---|
| Authenticated Clerk-subject identity; preserve legacy rows; close arbitrary-email provisioning | `apps/web/src/lib/auth/actor.ts`, users schema, `drizzle/0002_identity_foundation.sql`; `/api/users/route.ts` requires actor and returns410 | Native legacy preservation and PGlite duplicate-email tests; real Clerk bootstrap journey | Native legacy test uses SQL upsert directly, not `provisionActor`. No direct test found for concurrent `provisionActor`, absent/unverified/changing email or session/profile mismatch. This is missing evidence, not a demonstrated provisioning defect. |
| Create/list/rename/select workspaces; deterministic fallback; useful no-workspace state | Identity `application/core.ts`, `workspaces.ts`, `preferences.ts`; `client/settings.tsx`; shell/provider | Native operation replay, bootstrap/selection race and pagination; PGlite selected membership beyond100; rendered first/additional workspace and last-workspace leave; real Clerk first-workspace UI/switch | Historic N1 first-workspace regression is resolved in current source/harness. Current integrated rerun remains needed; do not reopen that historical source finding. |
| Tenant isolation, removed membership, stale browser responses/signout/user change | `lib/auth/workspace.ts`, mutation helpers, `lib/client/api-fetch.ts`, provider and keyed shell | Workspace/API client tests; native removal/transfer/service fences; rendered stale success/error/actor/signout cases; real Clerk cross-actor404 and removal404 | Client fetch and harness changed after native receipt684, so current client/UI evidence is separate. Native rerun alone does not verify browser fencing. |
| Exactly owner/member; atomic transfer/removal/leave; actual UI role policy | `workspaces.ts`, canonical owner pointer, deferred membership FK, Members/Language/Notifications views | Native transfer versus stale removal/member leave; service reauthorization; rendered successful transfer, member-language save and denied mixed owner-only patch | Real Clerk member journey proves denied owner actions and removal, not successful transfer through real signed-in UI. No absent transfer implementation established. |
| Explicit consent, verified email/token, expiry/replay/resend/no-op invitation rules | `application/invitations.ts`, token implementation, acceptance page and invitation UI | Lifecycle tests for verified secondary address, wrong address, replay after removal and expired/revoked states; native accept/revoke and late delivery/resend; token/constraint tests | Direct evidence remains incomplete for new/existing creation, all-unverified acceptance, exact expiry boundary through acceptance, another actor replay, duplicate-create/no implicit resend and already-active creation no-op. Separate concrete creation counterexample below. |
| Durable outbox/attempts, leases, crash recovery, bounded worker and truthful delivery | `application/run-deliveries.ts`, real configurable Clerk adapter, attempts schema, internal runner route and CLI | Adapter transport tests; PGlite disabled recovery/batch bound/provider evidence; native busy-workspace progress/concurrent workers/newer resend/late result; CLI tests | Controlled transport tests do not prove live invitation delivery. Verified existing/new recipient redirect/fragment behavior and deployed scheduler execution remain unverified. No provider send was performed. |
| Atomic append-only safe audit, isolation and pagination | `lib/audit.ts`, mutation helpers, `listAuditWithDb`, Activity UI | Audit unit tests; PGlite business+audit rollback; native pagination/audit UUID/rollback; rendered activity page2 | Real Clerk smoke does not cover every audit action/read/secret combination. No new absent audit implementation demonstrated. |
| Real account/profile/security/signout; actor timezone/region, workspace language and workspace/personal notification scopes | `IdentityAccount` mounts Clerk `UserProfile`; real signout; actor/workspace/member preference routes/UI | Rendered timezone/region and version fencing, language/notifications; real Clerk signout401 and language persisted reread/reload | Real Clerk profile edit/security/session capabilities and timezone/region/notification persistence are not established by five-pass receipt. They are implemented surfaces with incomplete provider acceptance evidence. |
| Honest loading/error/unavailable states and deferred surfaces | Assigned identity views mostly provide truthful states | Historical UI disposition explains restored unassigned baseline regions | Current Account Ad attribution/Classic/Delete source does not meet PRD unavailable disposition. See bounded root package below. These are root/shared/Performance handoffs, not automatic Identity writer authority. |
| Shared contracts/representative consumers; additive isolated migration; meaningful verification | `contracts.md`, framework/service docs, actor/workspace/jobs/audit exports, migration/schema | Framework/same-transaction reviews, API guards/validation tests, consumer binding tests, native12, combined suite/typecheck/build receipts | Acceptance must retain exact dependency/source pins and native skip boundaries. No broad live-provider acceptance follows from build or mock passes. |

## Concrete invitation creation counterexample — source-derived, not executed

At `apps/web/src/modules/identity/application/invitations.ts:86–105`, `createInvitation` checks already-active membership by selecting one subject-bound row whose `users.email` equals the submitted address, using `limit(1)`. `provisionActor` mirrors only the primary verified email, while invitation acceptance deliberately supports any currently verified secondary email.

For an already-active member whose trusted primary mirror is A and verified secondary address is B, an invitation submitted to B is not recognized by the creation membership check; the source continues to create an invitation and durable attempt. With configured delivery it can queue a send. This conflicts with the PRD already-active-recipient neutral no-op/no provider send/no success audit rule. Duplicate allowed contact emails also make the single-row membership lookup incomplete.

This is a confirmed source counterexample based on the actual predicates, not an executed reproduction, observed provider send, or authorization bypass. The inventory did not change or test it. Root should independently review the case and scope any next work; no Identity source GO is supplied here.

## Receipt reconciliation

- `docs/slowlane/recovery/transfer-evidence/test-receipts.json` records native Identity **12 passed,0 skipped** at `684ed34e9814579c8f63f56a60e9f59212c2cb19`, reviewed production helper parent95d. Comparing684→49 finds no changes to Identity application/infrastructure/native test, auth, audit or service source; client fetch/tests and rendered browser harness changed.
- Combined receipt at `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`: **542 passed,76 skipped**,126 files passed/17 skipped. Native opt-in skips remain skips.
- Real Clerk receipt at `e8831bb1b4f7ad083fff259030b2d4f7b4e64cc6`: **5 passed**. Recoverable `.slowlane/e2e-tools/tests/identity.spec.mjs` has four journeys plus setup: lifecycle, cross-actor denial, invitation/member removal, and scoped domain-page navigation. The14-page smoke performs no provider/payment/upload/order/consent mutation. It is not whole-PRD or whole-program acceptance.
- `apps/web/test-harness/identity-provider-browser.mjs` exercises much broader rendered Identity interaction using production components/provider but mocked Clerk/network. This is distinct evidence from signed-in real Clerk journeys.
- Historical received Identity handoff/audit says additive service/audit APIs were unpublished and integrated browser execution blocked. Exact49 contains those helpers and later transfer receipts supersede those specific historical states. Preserve the historical provenance without presenting it as current source state.

## Proposed bounded root-owned unavailable-settings package

Proposal for independent review before assigning a Luna implementation. It is not implementation authorization and changes no account attribution producer, authorization, API, DB or provider behavior.

### Exact source scope

Only `apps/web/src/components/fastlane/settings.tsx`, within the existing `Account` component around lines575–632, plus the smallest rendered regression addition below. Preserve `IdentityAccount`, its real Clerk `UserProfile` and signout, `IdentityProfilePreferences`, all other identity panels, device preferences and all unrelated settings/domain integrations.

Current concrete defects:

1. Ad attribution uses `useStored("attribution", true)` and active toggle while its description claims turning it off clears saved clicks and stops queued events. The account attribution policy producer is unimplemented; do not replace this with invented server behavior or treat the device value as persisted consent.
2. Classic app states it remains available until an unspecified sunset and exposes an active button which opens replica copy. PRD disposition is unavailable until an approved destination exists.
3. Delete account promises removal of the actor and owned workspaces with email confirmation, but opens an unrelated replica security modal. PRD excludes deletion until approved retention/cascade requirements.

### Proposed copy and interaction

- Keep Privacy/Ad attribution placement. Replace Allowed/Off state and toggle with explicit unavailable status and explanatory copy, for example: **“Unavailable. Ad attribution controls are not connected yet.”** Remove the clear-clicks/stop-events claim. Prefer static explanatory content or a disabled control; do not submit any request, write localStorage, or show a saved/success state.
- Keep Classic app section but show **“The classic app is unavailable from this release.”** Remove the sunset promise and active navigation/modal action; optionally retain a disabled “Back to classic” button with nearby explanation.
- Keep account deletion discoverable but show **“Account deletion is unavailable in this release.”** Remove the removal/email-confirmation promise and active destructive/modal action; optionally retain a disabled “Delete account” button with nearby explanation. Do not suggest that configuring live Clerk alone enables deletion.

The above copy is a proposal consistent with the PRD, not a new product/provider contract. Static unavailable content is the smallest and least ambiguous implementation.

### State/import cleanup

Remove Account-local `attribution`/`setAttribution` and `modal`/`setModal`, and Account's now-unreachable modal subtree. Keep its existing `notify: _notify` prop signature unless the reviewer prefers the tiny corresponding call-site cleanup. Do not clear or migrate historical localStorage; stop consuming it as authority for this surface.

Do not remove `useState`, `Modal`, `Toggle`, `Button` or `useStored` imports indiscriminately: this shared file has other consumers. Recheck file-local references after the Account-only edit and remove an import only if no remaining consumer exists. No new imports or provider/Performance API are needed.

### Smallest meaningful rendered regression

Extend existing `apps/web/test-harness/identity-provider-browser.mjs` in its normal production Slowlane shell branch after `window.__identityOpenShell()` and before workspace-layout/action flows. Navigate with the existing `window.__identityNavigate("/settings/account")`, assert the three unavailable explanations, and assert Ad attribution has no enabled switch and Classic/Delete have no enabled actionable buttons. Assert the obsolete clear-click/queued-events, sunset and deletion/email-confirmation promises are absent.

Also assert that the real Account component still renders its mocked Clerk profile marker (`Mock Clerk profile settings` from this harness), Sign out, timezone and region controls. This makes accidental removal of actual account integration visible without exercising provider effects. Navigate back to the route expected by the existing next flow. Keep the check outside the optional `WORKSPACE_LAYOUT_REGRESSION` branch so ordinary harness execution covers it.

If disabled buttons are chosen, assert disabled state and explanatory text; if static content is chosen, assert no button with those action names. Do not test a specific JSX layout or duplicate static strings unnecessarily. No new harness, package, authentication fixture or server/database behavior is needed. The existing harness already loads the production shell/settings and provides mocked Clerk and controlled responses.

### Review and later validation boundary

Independent reviewer should approve the exact bounded source/test diff for truthful unavailable behavior, ownership confinement, preserved real Clerk/account/preferences integration and absence of attribution/deletion/provider effects. Root can then assign the implementation under its chosen route. Later validation should run the existing rendered harness and appropriate formatting/typecheck checks sequentially, recording exact source/dependency pins. This inventory ran none of them. Native12 is unrelated to this static UI disposition and need not be broadened because of it.
