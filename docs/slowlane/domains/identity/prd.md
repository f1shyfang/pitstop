# Identity, workspaces and access — PRD

Status: authored for independent PRD review; no implementation GO.
Owner: identity domain. Repository: `f1shyfang/fastlane-proj`. Domain branch: `MichaelF/slowlane-identity`, dispatch baseline `bc2f4426d7b55172766a30c00f1feadcfa938357`. Migration reservation: `0002`.

## Authorship and evidence

This document is independently authored/reworked by the replacement planner after inspecting repository sources, rather than relabeling the earlier Luna drafts. Requested route: `gpt-6.1-sol`, reasoning `medium`; coordinator reports the routing tool accepted it. The underlying runtime model is not independently introspectable. Earlier `prd.md`, `prd-v1.md`, review and disposition files remain historical inputs. Their findings informed decisions but do not supply this document's authority.

Inspected with GitHub repository access: latest `docs/slowlane/program.md` on `MichaelF/slowlane-backend`, including binding user model correction (coordinator identifies program blob `9319c17382e5841f6e9fdd0fed10f8421b20394e`); domain-branch `docs/slowlane/domain-brief.md`; `apps/web/AGENTS.md`; `src/components/fastlane/{app,settings,ui}.tsx`; `src/app/layout.tsx`; `src/proxy.ts`; `src/app/api/users/route.ts`; `src/lib/composition-root.ts`; users infrastructure schema/database/repository and presentation handler; `apps/web/{package.json,drizzle.config.ts}`. Paths beginning `src/` here are relative to `apps/web/`.

Observed: ClerkProvider and clerkMiddleware exist, but middleware alone does not implement route authorization. The only inspected API creates users from arbitrary submitted email. Its users table has a unique nonnullable email and no Clerk subject. Settings and selector use fixtures/localStorage; account identity, session date, people and activity are fixtures. UI explicitly distinguishes owner/member, with ordinary work allowed for members. Its direct-add copy promises existing accounts can join without invitee consent; this PRD deliberately changes that behavior as described below. No rendered UI, database migration, or live Clerk flow has been verified.

## Outcome and boundaries

Replace simulated identity/workspace behavior with authenticated, persistent state while preserving visual design and the Next.js App Router, Clerk, PostgreSQL/Neon and Drizzle stack. Later domains receive one reusable foundation for server-only database access, authenticated actor, workspace authorization, role checks, errors/validation, and frontend context/fetch.

Clerk is authoritative for authentication, verified email claims, profile and account security. Slowlane's PostgreSQL records are authoritative for canonical application user IDs, workspace IDs, membership, roles, invitations, actor preferences and identity audit events. Clerk Organizations are not a second workspace authority. Browser selection grants no access. All workspace records and operations require active server-verified membership; actor bootstrap, authorized workspace listing/creation and invitation acceptance work without a selected workspace.

Identity includes workspace creation/list/selection/rename, people and invitation lifecycle, ownership transfer, actor timezone/region, workspace language and notification preferences, identity audit reads, actual Clerk-backed account/security/signout integration, and shared contracts. It excludes business data, billing/entitlements, social connections, publishing, attribution processing, API-key issuance, account/workspace deletion, classic application migration, production migration/deployment and paid provider effects.

## Product behavior

### Actor and first visit

Resolve a verified Clerk session to exactly one app user keyed by Clerk subject, idempotently under concurrent requests. Never accept browser-provided actor identity. Email is contact/claim evidence, never identity. An authenticated actor without any workspace gets a useful empty state and can create a workspace; no fixture workspace or membership is silently invented. Creating a workspace atomically creates its owner membership and audit record. Billing can later enforce a real entitlement contract; until integrated, show actual availability without the fixture assertion that a plan forbids another workspace.

Existing user rows may have been created by the unauthenticated email endpoint and are untrusted. Preserve them without automatically binding a matching Clerk email, transferring data, or fabricating addresses. The schema must permit a new subject-bound actor despite a legacy email collision and permit users without verified email. Reconciliation of legacy data is explicitly out of scope until separately proven control/administrative policy exists. Email changes, aliases, multiple verified addresses and concurrent first visits must not merge identities. `/api/users` must cease arbitrary-email provisioning: secure authenticated replacement or retirement with documented compatibility behavior.

### Workspace lifecycle and selection

Use stable database IDs, never workspace display names, as tenant identifiers. Any authenticated actor can create an available workspace. Creator becomes its owner. Names are bounded editable labels; duplicate names do not imply shared identity. Active members can list/read their workspace and member roster. Only its owner can rename it.

Selected workspace is a server-backed actor preference. Bootstrap validates it against current membership. If missing or removed, choose the earliest joined active workspace using a stable ID tie-break and persist that fallback; if none, return null and show the no-workspace state. A failed preference write must not show a persisted success. Selection remains non-authoritative on every API request. Switching, signout and membership loss clear old workspace data and cancel or discard stale responses, so workspace A cannot overwrite B and a later browser user cannot inherit the previous actor's data.

### People and permissions

There are exactly two roles: owner and member. A workspace has one owner; transfer atomically promotes an existing active member and demotes the prior owner. No generic role-edit or owner-invitation path bypasses transfer. Owners cannot leave/remove themselves before transfer; users may leave as members. Concurrent ownership/removal/acceptance operations must preserve a valid owner and avoid partial state. Removed members immediately lose authorization on subsequent requests. A later invitation may rejoin them only through fresh consent, as a member.

| Capability | Owner | Member |
|---|---|---|
| Read workspace, active member roster and identity activity | Yes | Yes |
| Normal work, approvals, credits/Relay, language/post preferences, autopublish | Subject to owning business domain | Subject to owning business domain |
| Rename workspace; invite/revoke; remove a member | Yes | No |
| Leave workspace | Transfer first | Yes |
| Transfer ownership to an active member | Yes | No |
| Connect/disconnect accounts; change plan/buy credits | Owner required by respective domain | No |
| Delete account/workspace | Unavailable in this release | Unavailable in this release |

The UI must derive "you own" and action visibility from actual role. Member functionality from existing UI is preserved, not globally restricted to owner by the foundation. Business domains enforce their own additional rules using shared membership/role context.

### Invitations and consent

Every recipient, including an existing Slowlane user, must explicitly accept. Change "Add or invite"/direct-add copy to explain invitations. An owner creates member-only invitations; an email submission never adds membership, reveals whether an account exists, or grants ownership. Creation and delivery are separate facts. The owner sees pending membership invitation status and truthful delivery status; the UI says "email sent" only after a configured adapter confirms provider acceptance, which is not proof of inbox delivery.

Invitations expire 14 days after server creation. Normalize addresses by trim and lowercase for matching only; no provider-specific dot/plus alias folding. Acceptance requires authenticated Clerk subject plus a currently verified matching email from trusted Clerk data and possession of the single-use invitation capability. It never changes Clerk identity. Tokens must be unguessable, protected from logs/audit/URLs leaking to third parties, and stored safely; exact transport belongs in the spec.

Lifecycle is pending -> accepted, revoked or expired. At `now >= expiresAt`, acceptance fails. Duplicate pending invitations for the same workspace/address return the existing invitation without extending expiry or sending again implicitly. Explicit resend is owner-only, throttled, keeps expiry, and cannot reactivate a terminal invite. To invite after expiry/revocation create a new invitation. Inviting an already-active member yields a neutral no-op without provider send or success audit. Same accepting actor may replay successful acceptance idempotently, without another audit or membership; it cannot recreate membership after later removal. Another actor cannot reuse an accepted capability. Acceptance of an already-active member consumes the invitation without changing role, with truthful no-new-membership outcome. Concurrent acceptance creates at most one membership; accept/revoke/expiry races have exactly one terminal winner. Revocation is idempotent and cannot undo accepted membership.

Database failure cannot be reported as pending success. Provider failure/unavailability may leave a persisted pending invitation with failed/unavailable delivery status and a safe retry action; no fictitious sent message. If no configured verified delivery adapter is available, invitation delivery acceptance remains blocked and the UI states that clearly. Development tests use controlled adapters, never represent these as live delivery.

### Settings and activity disposition

Every touched identity surface must show loading, empty, error, unauthorized or unavailable states honestly. Failed writes retain/recover the last confirmed state with an actionable error. Fixture identities, counts, dates and identity audit events must disappear from live identity surfaces.

| Existing surface | Authority and release disposition |
|---|---|
| Selector and Workspaces | Identity list/create/select/owner rename, persisted by ID; remove fixture plan limit |
| Members | Identity roster, invitation/delivery status, removal/leave and transfer; actual role copy |
| Activity | Paginated persisted identity/workspace audit events with actual actor/time; identify this scope, remove "everything forever" promise and invented business events; business activity supplied later by its owning domain |
| Account name/email/photo | Clerk-authoritative values; supported Clerk profile UI/API, honest provider errors, no local success |
| Password/security/session/signout, sidebar signout | Supported Clerk security/session UI and real signout, actual capability/session data; no fixed password/session claims |
| Timezone and region | Actor preferences in identity; bounded supported timezone IDs and country codes with current labels; defaults are disclosed defaults, not inferred business facts |
| Ad attribution privacy and website tracking | Performance domain; disable unsupported controls with clear unavailable state until its real consent/queued-event contract exists; no promise of clearing events from local toggle |
| Notification email settings | Identity persists owner-managed workspace email/failed-post/disclosure toggles and actor-in-workspace personal toggles; preference saved is distinct from notification delivery, which is unavailable until a real consumer/adapter exists |
| Browser notifications/theme/tour | Device/local UI behavior only, labeled accordingly; browser permission/unsupported states truthful; no security or tenant data in device preference |
| Language | Identity persists workspace writing-language default, editable by any active member; later creative/planning consumers read the shared preference without duplicate storage |
| Post choices/caption styles | Creative/planning domain workspace defaults; shared context and actual member permission handoff |
| Autopublish and post labels | Publishing/provisioning domain; shared authorization only, no fictitious execution |
| Connected social/ad accounts | Publishing/advertising/provisioning; owner policy and integration status enforced there |
| Billing/credits/API access purchases | Billing and future API credential owner; never emit real purchase/key success from fixtures |
| Classic app and account/workspace deletion | Explicit unavailable state; no destructive flow until destination/retention/cascade requirements are approved |

Shared-file ownership must be assigned by coordinator before editing settings/app/provider/config/legacy routes. Identity implementation must integrate its assigned surfaces, not stop at endpoints. Unassigned cross-domain surfaces are documented handoffs rather than claimed completed integrations.

### Audit and security

Successful workspace creation/rename, invitation creation/revocation/acceptance and delivery status changes, membership leave/removal, and ownership transfer generate append-only identity audit records. State changes and their audit records commit atomically; external delivery status is recorded after verified provider result. Include workspace, actor (or explicit system actor), action, target IDs, server timestamp and allowlisted safe metadata. Do not store invitation secrets, credentials, full provider errors, or unnecessary email/profile history. Replays/no-ops do not create misleading success events. Members can read their workspace's safe identity activity; invitation capabilities/delivery secrets are never exposed. Retention is not promised forever; deletion/retention policy remains a later product decision.

Require server-only persistence, bounded strict input validation, sanitized errors/logs, consistent error envelope/status, cookie-authenticated mutation protection, and no cross-actor/workspace cache reuse. Missing/inaccessible workspace IDs return indistinguishable access responses. Membership and required role must be rechecked transactionally for mutations racing removal/transfer. Bootstrap/join paths have actor authorization without circular selected-workspace requirement.

## Acceptance and release evidence

1. Signed-out requests fail; forged actor/workspace/role input cannot impersonate or cross tenants. Two users/two workspaces prove read/write/resource-ID isolation, including stale browser state and removed membership.
2. Clerk-subject provisioning is idempotent concurrently, permits absent/unverified/changing email, and safely handles a pre-existing same-email legacy row without claiming it. Arbitrary-email legacy provisioning is closed.
3. Workspace create/rename/selection persist. No-workspace and removed-selected-workspace fallbacks are deterministic. Browser signout/user change and delayed A responses cannot disclose A data in B.
4. Owner/member matrix holds in API and UI. Atomic transfer and concurrent transfer/removal preserve one owner; member work remains available where business policy permits.
5. Invitation tests cover new/existing users, wrong/unverified address, 14-day boundary, duplicate/resend, same/other actor replay, removal after acceptance, accepted/revoked/expired races, already-active invitee, provider failure/unavailability and truthful separate delivery state.
6. Audit rows persist atomically with mutations; pagination/read isolation and secret-free metadata are verified. UI shows actual identity, memberships and audit records rather than fixture replacements.
7. Account/profile/security/signout use verified Clerk capabilities. Timezone/region persist per actor, writing language per workspace, and notification preferences at workspace/actor-in-workspace scope. Unavailable/deferred settings do not imply persistence or provider action.
8. Shared server/frontend contracts are documented and tested by representative consumer operations. Migration `0002` is reviewed, additive in data retention, preserves legacy rows, and is applied only to verified isolated PostgreSQL; current production configuration is never used.
9. Meaningful unit/API/database/concurrency tests and rendered UI integration verification supply evidence. Mock providers demonstrate behavior only; live Clerk/profile/invitation criteria require separate controlled configured verification.

## Gate and blocker ledger

Next: independent `gpt-6.1-sol` medium PRD review, resolve findings, then author technical specification, independent specification review, implementation plan, coordinator GO, Luna high implementation and independent Sol code review. No implementation begins before GO.

No safe cloud development/test database or live Clerk delivery/configuration capability has been verified. The coordinator's isolated Mac database is inaccessible here; existing Neon configuration is reported production. These block migration/runtime database and live provider acceptance, not planning. Shared-file write assignments remain pending. Before coding, comply with `apps/web/AGENTS.md` by reading relevant installed Next.js 16 guides. The specification must settle import paths, exact API/error/schema contracts, tenant-safe resource references, CSRF/transaction/caching rules and migration journal conventions before later domains implement against them.


## Coordinator scope and execution amendment

Latest backend program was re-read after root's autonomous implementation authorization and root's explicit shared/UI allocation. This amendment is included in independent review and supersedes the earlier no-GO-at-all stopping point: after accepted specification and independently accepted implementation plan, root conditional GO authorizes Luna high implementation and independent Sol medium code review without another permission request. Production/live paid/provider effects remain excluded.

Identity receives shared foundation/config/migration/auth/client integration and only Slowlane shell selector/provider/auth portions in app.tsx; Home, Composer, Thread and sidebar credit/billing surfaces are excluded. In settings.tsx only Account, Workspaces, Members, Activity, Language, Notifications and identity preferences are assigned. Use surgical edits; other settings stay with their domain. Actor greeting fixture removal inside Home is a root integration handoff, not identity's assigned edit.

Root assigns identity persistence for writing language and notification preferences as reflected in the matrix above. Saving preferences must not claim an email/browser notification was sent or scheduled; no delivery consumer exists yet. Browser notification permission remains device-specific. Root also requires PostgreSQL-backed durable invitation attempts/outbox and leases with an authenticated bounded scheduler/CLI runner, recoverable across process termination. HTTP response completion alone cannot be the delivery guarantee. Provider adapters are real/configurable and deterministically integration-tested when live credentials are absent; live verification remains separately blocked.
