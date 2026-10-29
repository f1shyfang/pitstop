# MVP free pilot policy and essential Identity plan — 29 October 2026

Status: **PLAN ONLY; independent Root review required before Luna implementation.**

Base: `7016c7f77472c9b830c508999ad3f687921386ea`, inspected in canonical `/workspace/slowlane-cloud-master`. Isolated branch: `MichaelF/slowlane-mvp-pilot-policy-plan-20261029`; worktree: `/workspace/slowlane-mvp-pilot-policy-plan-20261029`. This package changes only this document. It makes no database, schema, provider, credential, production-source, deployment or installation request. All existing refs, worktrees, evidence and database targets remain preserved. No Identity successor is requested.

## Authority and completion

The latest user objective replaces the old deadline and the earlier exclusion of live authentication acceptance. Billing payments/subscriptions are deferred from MVP journeys. The product must explicitly provide **FREE pilot workspace access with fixed limits**. Real sign-in, workspace membership and backend authorization remain required; invitations, advanced role management and account administration are deferred. All eight other domains and essential Identity require actual end-to-end acceptance, including their real provider boundaries. A flow included in the final MVP manifest cannot finish failed, blocked, skipped or unverified. A missing credential is a current blocker to report and resolve while independent work continues; an unavailable screen or mocked provider is not its acceptance.

Program.md's historical payment policies, two-hour windows and auth deferrals describe earlier checkpoints. Preserve them as history; add a dated superseding policy entry during implementation. Existing prohibitions on production migrations and unauthorized external paid/public effects remain relevant: free access does not itself authorize buying supplier accounts, ad spending or public posting. Root must bind the real acceptance environment/effect authority before those checks.

## Source findings that determine the implementation

| Boundary | Current source and implication |
| --- | --- |
| Workspace creation | `modules/identity/application/core.ts:createWorkspaceWithDb` locks `identity_preferences`, checks actor/operation replay, then creates workspace, owner membership, defaults, operation and audit atomically. It currently has no quota or pilot grant. Bootstrap does not silently create a workspace. Preserve both behaviors. |
| Real authority | `lib/auth/actor.ts` provisions/resolves by verified Clerk subject, never by email. `lib/auth/workspace.ts` and `lib/jobs/service.ts` provide current membership/owner fences and genuine purpose capabilities. Pilot policy must consume these, not replace them. |
| Paid dependencies | Billing `entitlements.ts`, `consumer-contracts.ts`, `queries.ts` and `publishing-capacity.ts` independently require approved catalog/current paid subscription and active explicit funding scope. A new sidebar badge or summary result alone cannot enable consumers. |
| Producer contracts | `billing/infrastructure/consumer-runtime.ts` offers caller-owned AppTx operations and requires producer-owned persisted evidence for upload/social/research/creative settlement. `media-quota.ts` already handles original holds after downgrade; Publishing has separate owner callback and worker terminal evidence paths. Preserve these distinctions. |
| Creative | `creative/infrastructure/runtime.ts` defaults output quota to null, capabilities to disabled and Billing to unavailable. The genuine default composition must bind quota, access, materialization and provider; injected harness success cannot close this. |
| Intelligence | `intelligence/infrastructure/runtime.ts` has `analysisReady`, `billingReady`, `privacyReady` false; workers have a Billing port. Pilot enables only the policy dependency after real privacy/provider bindings exist. `maxCompetitors: 10` is an existing actual numeric limit. |
| Planning | `planning/infrastructure/relay-runtime.ts` returns unavailable authorization and Billing even when a gateway exists. Bind current authorization and pilot reservation/settlement in the actual runtime. |
| Publishing / Performance | Social capacity checks `features.publishing` and `caps.social_connections`; Performance directly resolves approved paid analytics through `performance/infrastructure/billing-entitlement.ts`. Both need the same pilot decision source. |
| Advertising | `advertising/application/server-composition.ts` defaults Billing dependency to `unavailablePolicy`. Replace only policy eligibility with a real pilot decision; keep owner launch authority, dependency versions, provider evidence and budgets. |
| Provisioning | `provisioning/presentation/runtime.ts:getProvisioningHandlers` binds `unavailablePurchasePayment()` despite having a separate Stripe worker factory. Free pilot provisioning needs an explicit sponsorship model; returning fabricated `authorized` or `confirmed` cash evidence violates the existing port's meaning. |
| Numeric catalog | No approved commercial numeric catalog is shipped. Billing PRD explicitly calls UI amounts candidates; `0010` installs no fixture credits/rates. Test snapshots such as social cap 1 or video cap 25 are fixtures, not approved production limits. Use existing meter names and action registry; the proposed numbers below require Root's policy ratification. |
| Prior proof | Recovery at this base expressly leaves all-domain acceptance open. Performance's real Next 402 is genuine denial evidence, not analytics success. Creative lease-expiry counterexample and metadata admission remain open. Old Clerk and mocked browser receipts are scoped historical proof only. |

Read inputs: `apps/web/AGENTS.md`; `docs/slowlane/{program,shared-contracts,ui-ownership}.md`; Identity/Billing PRDs and contracts; received Identity/Billing recovery handoffs; Identity acceptance refresh; current cloud-master and user-flow continuation/recovery evidence; metadata Stage C remaining execution plan; production files above and Identity/Billing UI. This planning task does not execute a Next.js code change; future writers must read the installed Next documentation required by AGENTS.md before code edits.

## Proposed fixed policy: `mvp-free-pilot-v1`

Recommend a persistent **workspace-scoped, nonrenewing allowance** for this pilot version. All amounts are finite; no calendar rollover, free-trial expiry guess, top-up, automatic renewal or reset through rename/relogin/regrant. A deliberate later policy version is a separate reviewed change. Existing retained content and exact existing settlements survive exhaustion/revocation; new work is denied with remaining/limit and no upgrade CTA.

| Limit | Proposed fixed value / unit | Counting and provenance |
| --- | --- | --- |
| Owned pilot workspaces | 2 per verified app actor | New proposed value; allows real switching/isolation. Existing third-party memberships do not consume owner slots. Existing over-limit workspaces remain readable. |
| Members | Existing owner/member memberships retained; no new pilot invitations | Do not delete members or block existing members with an invented one-seat cap. New workspace has its real owner membership. Membership is never a grant consequence for another actor. |
| Stored media | 1 GiB = 1,073,741,824 bytes per workspace, used + held | New proposed capacity using existing `storage_bytes` units. Existing upload-specific 100 MiB/30s demo and 10 MiB/60s pronunciation bounds remain separate and unchanged. Generated outputs consume this same capacity. |
| Static outputs | 50 successful requested outputs per workspace | New proposed count using `creative.static` / `static_creations`; reserve one per promised output, including personas mapped to the same output family. No provider retry charge. |
| Video outputs | 10 successful requested outputs per workspace | New proposed count using `creative.video` / `video_creations`; format-specific duration/model policy remains explicit. Multi-output requests reserve each output or are rejected if unsupported. |
| Research | 20 research operations per workspace; each at most existing bounded input/result/provider request limits | New proposed count using `intelligence.research`. One operation cannot hide unlimited fanout; enumerate each allowed research type and its existing finite bounds before binding. |
| Relay | 100 requests per workspace; one provider completion per request; at most 8,192 input and 2,048 output tokens | New proposed count using `planning.relay`; retain any stricter existing gateway limits. Provider/model token budgeting must enforce these bounds before enablement. |
| Social connections | 5 held + active connections per workspace | New proposed capacity using existing `social_connections`; disconnect only frees capacity after genuine persisted closure. One account cannot be counted twice on replay. |
| Competitors | 10 per workspace | Existing Intelligence runtime limit, retained. |
| Active campaign configurations | 10 Planning campaigns and 10 Advertising campaigns per workspace, distinct meters | New proposed capacities. Archive/delete frees a slot only after the owning domain records the genuine lifecycle transition. Archived drafts remain readable. Campaign counts do not bound external spend; ad budgets require their own authority. Separate meters avoid a cross-domain duplicate-count convention. |
| Provisioning | 1 supplier-delivered sponsored account per workspace, plus a finite exact supplier amount/currency ceiling | New proposed unit cap. Amount ceiling cannot be invented without supplier offers and sponsor budget. This part remains a policy/access blocker, not implementable cash success. See below. |

Allow analytics and normal authorized in-app APIs under the pilot; this does not enable API-key issuance or an unimplemented public API product. Publishing has a proposed fixed 50 successfully published posts per workspace and an atomic `publishing.posts` lifetime meter, in addition to real schedule/job/provider rate limits. Do not mistake five connection slots for a publication-volume cap.

The main recommendation is fixed lifetime counts, rather than commercial credits with guessed exchange rates. Show “FREE pilot” and remaining action/capacity units; do not call these purchased credits or show a paid period. Missing policy mappings deny that operation; `null`, zero and absent limits cannot mean infinity. Root may adjust proposed quantities before approval, but implementation and acceptance must pin one exact immutable numeric matrix.

## Persistent grant and quota design

Keep policy ownership with Billing's existing entitlement/quota producer, even though the Billing commercial product is deferred. Add a server-only pilot submodule, not a second auth system. Suggested minimal exports: `getPilotAccessInTransaction(tx, authorizedScope)`, `grantPilotWorkspaceInTransaction(tx, ownerContext, sourceOperation)`, `reservePilotActionInTransaction(tx, context, command)`, `settlePilotActionInTransaction(tx, capability, persistedEvidence)`, and `readPilotUsageInTransaction(tx, context)`. Use actual AppTx and typed Identity contexts. Exact public TypeScript contracts require a reviewed producer/consumer alignment before separate consumer writers start.

The proposed producer contract to pin in that review is:

```ts
type PilotMeter = "creative.static" | "creative.video" | "intelligence.research"
  | "planning.relay" | "storage.bytes" | "publishing.connections"
  | "publishing.posts" | "planning.campaigns" | "advertising.campaigns"
  | "provisioning.accounts";
type PilotDecision = {
  grantId: string; policyVersion: "mvp-free-pilot-v1"; policyHash: string;
  state: "active" | "revoked";
  meters: Record<PilotMeter, { limit: string; used: string; held: string }>;
};
type PilotReservationCommand = {
  operationId: string; producer: "creative" | "intelligence" | "planning"
    | "publishing" | "advertising" | "provisioning";
  jobOrResourceId: string; idempotencyKey: string;
  canonicalIntent: string; // producer-validated canonical JSON, bounded 32 KiB
  meters: Array<{ meter: PilotMeter; units: string }>;
};
// All operate on caller-owned AppTx; never open/commit a nested transaction.
getPilotAccessInTransaction(tx: AppTx, ctx: WorkspaceContext): Promise<PilotDecision>;
grantPilotWorkspaceInTransaction(tx: AppTx, owner: WorkspaceContext,
  source: { operationId: string; source: "workspace_create" | "owner_enrollment" }
): Promise<PilotDecision>;
reservePilotActionInTransaction(tx: AppTx, ctx: WorkspaceContext,
  command: PilotReservationCommand
): Promise<{ reservationId: string; state: "held" | "captured" | "released";
  policyHash: string; intentHash: string }>;
settlePilotActionInTransaction(tx: AppTx, capability: ServiceCapability,
  command: { reservationId: string; producerOperationId: string;
    outcome: "capture" | "release"; evidenceRevision: string }
): Promise<{ state: "held" | "captured" | "released" }>;
readPilotUsageInTransaction(tx: AppTx, ctx: WorkspaceContext): Promise<PilotDecision>;
```

Here `WorkspaceContext` is the real Identity export, not Billing's older caller-populated role/version shape. Every new-work method reloads membership/grant under the supplied transaction's workspace fence; no prior context object suffices as proof. Reserve rejects empty/duplicate/unknown meters, nonpositive or oversized units, foreign producer-meter combinations and caller-selected policy hashes/limits. It derives actor/workspace and immutable policy from server context and grant. Context workspace IDs never come from reservation request bodies. Producer registration is a closed server map: Creative static/video/storage; Intelligence research; Planning Relay/campaigns; Publishing connections/posts; Advertising campaigns; Provisioning accounts. Storage used by Brand is reserved through Creative's upload producer, not a new unrestricted caller.

Terminal settlement reads the reservation first only to discover immutable scope, validates the actual capability against `<producer>.jobs.run`, and then invokes that producer's registered persisted evidence verifier on the exact AppTx. The caller cannot supply units, workspace, actor, lease or provider proof as authority. The verifier reloads real job/resource/provider evidence, live lease/fence where applicable, and original binding before the quota state changes. Existing current-owner OAuth completion uses a separate typed `settlePilotOwnerConnectionInTransaction(tx, owner, {reservationId, operationId, expectedVersion})` export with the existing Publishing persisted-result/audit/CAS verifier; it never fabricates a worker capability/lease. Add `releasePilotCapacityInTransaction(tx, ctx, {reservationId, resourceId, expectedVersion})` for current authorized deletion/disconnect and a narrow genuine-service counterpart for verified terminal cleanup. Only finite capacity meters may decrement used; lifetime action consumption is immutable. These two specialized paths are mandatory contract exports before Publishing/Creative binding, not permissions for generic caller-authored settlement.

Proposed additive tables (final names/DDL require migration-owner review):

1. `billing_pilot_policies`: immutable version, canonical policy hash, typed finite snapshot, enabled provenance/time. No Stripe price/customer/subscription fields. A policy is enabled by reviewed server configuration/install step, never browser JSON.
2. `billing_pilot_workspace_grants`: UUID, workspace UUID, policy/version/hash, source operation, issuer/provenance, granted-at, current state `active|revoked`, revocation version/reason/time. Unique `(workspace_id, policy_version)` and immutable original grant identity. Append audit on issuance/revocation. Grant authority is current owner plus enabled pilot policy, or a separately purpose-scoped administrative enrollment operation; there is no browser-supplied grant amount.
3. `billing_pilot_usage` and `billing_pilot_reservations`: workspace/grant/meter, used/held bounded nonnegative integers; operation UUID, initiator, producer/job/resource identity, canonical intent hash, policy hash, units, state and evidence revision. Unique tenant/producer/idempotency key and tenant-composite references. Counts do not restart when grant state changes. Persist terminal settlement/audit and unique semantic effect keys. Storage/social/campaign capacity releases follow verified resource lifecycle; successful lifetime actions remain consumed after output deletion.

Prefer extracting/reusing proven Billing quota arithmetic/evidence validators rather than copying whole financial ledger code. Existing `billing_occupancy` and allocations currently participate in account/funding contracts: do not overload them with a fake account/link or pretend a free grant is a paid subscription. If reuse requires schema changes to introduce a real grant backing, document them explicitly and review old-account behavior first. Pilot reservation IDs may be stored in Creative/Planning/Intelligence text reference columns, but every lookup must resolve the correct backing type explicitly; never attempt a legacy cash capture because both IDs happen to be UUIDs.

### Enrollment and Identity creation

New workspace creation should atomically commit owner membership, workspace defaults, Identity operation/audit, and exactly one pilot grant. Implement a narrowly injected composition callback or reviewed shared admission helper; avoid Identity importing payment services. Serialize the actor's owner-slot count using the existing preference row/advisory fence, then create the workspace, then acquire its workspace fence before grant rows. Existing operation replay must precede the new-slot check and return the original result without refilling. A failed grant/audit rolls back creation and membership.

Existing workspaces require explicit authenticated owner enrollment, one grant per workspace/policy. A current owner clicking “Enable FREE pilot” is sufficient enrollment authority for that workspace after policy ratification; no auto-attachment to any billing account and no cross-workspace grant. Bootstrap/summary GET must not enroll or mutate grants. Existing members may use an active grant through their current membership but cannot issue/revoke it. Existing owner transfer APIs remain authorized as before; grant belongs to workspace, not transferable financial account assets. No new transfer UI in MVP.

Owner-slot exhaustion denies creating/enrolling another pilot workspace; preserve existing authorized records. Current server membership controls reads regardless of grant state. Never add “pilot mode” exemptions in middleware, actor provisioning, workspace resolution or service capability checks.

### Transaction and idempotency coordination

New work: current workspace/role fence → grant row → sorted meter rows → producer operation/job/outbox. Account/financial locks remain the existing order for old financial operations; pilot paths must not interleave new grant locks into legacy terminal locks. Owner-slot enrollment uses actor serialization before workspace lock; no other pilot command may acquire that actor lock after workspace lock. Publish the final common order before implementation.

Reserve all needed action/capacity meters and producer job/outbox in one caller-owned transaction; failure rolls back the full family. Quota checks use `used + held + requested <= limit`, including exact-cap boundary, safe integer/decimal serialization and positive request bounds. Provider HTTP runs after commit. Unique idempotency keys bind workspace, actor, producer, operation, canonical inputs, policy and promised outputs. Matching replay returns existing operation; changed payload fails conflict; concurrent same-key requests create one job/hold.

Dispatch rechecks membership/role, active grant, current domain consent/source authority, provider capability and durable lease/fence. Grant revocation denies new work. Existing accepted submissions still reconcile via genuine purpose-scoped capabilities and persisted immutable producer/workspace/operation/provider/lease proof. Terminal paths cannot create a new command, refill quota, redispatch, or restore removed-member read access. Capture only verified delivered output/research/Relay/post outcome, release definitive failure, retain unknown holds. Expiry/timeouts alone do not free holds. For existing storage reservations, within-held settlement remains possible after revocation; positive growth requires current capacity.

Cross-domain obligations: Creative counts outputs and bytes; Intelligence supplies real research outcome/usage evidence; Planning supplies one actual completion plus durable settlement outbox; Publishing counts connections and, if needed, successful posts and preserves owner callback audit/CAS; Advertising retains launch budgets and current policy dependency version; Performance reads the pilot analytics decision/version; Provisioning uses the sponsored model below. No domain gets a constant `allowed` adapter or a fake reservation token.

## Provisioning and advertising costs: policy ambiguity to resolve internally

Recommended interpretation: FREE is the user's Slowlane access price, not fabricated zero supplier cost or unlimited ad spend. The user has explicitly removed customer payments from MVP journeys, so do not require Stripe checkout to use included provisioning. Add an explicit **sponsored fulfillment authorization** backed by a finite operator-funded supplier allowance, supplier offer revision/amount/currency and workspace unit reservation. This is separate from `PurchasePaymentPort`; existing payment enums/rows continue to mean actual cash operations. Add a discriminated order funding source (`customer_payment` legacy versus `pilot_sponsor`) with genuine sponsorship settlement/projection, not `payment_state=confirmed` masquerading as payment. Supplier delivery still needs real authenticated evidence, assignment/handoff and cancellation/reconciliation. Keep legacy purchase recovery intact. Root should assign this cross-domain amendment before Provisioning implementation; supplier identity/protocol/access and sponsor ceiling are the concrete unresolved inputs.

For advertising, use a genuinely owner-authorized connected vendor sandbox/test ad account with finite campaign/daily/lifetime budget. FREE pilot must not pay or waive vendor media spend implicitly. Real no-spend account reads/paused creation may be independently accepted, but cannot stand in for included activation lifecycle. Root must establish a genuine vendor sandbox/test mode capable of the included lifecycle. If unavailable, record that as an acceptance blocker; this plan does not request or authorize live spend. Provider transport fixtures alone do not meet the new real-provider objective. Provisioning likewise targets genuine supplier sandbox/test accounts where supported and requires actual supplier selection/configuration. Do not silently remove provisioning or activation from the eight-domain manifest to avoid this issue.

## User-facing scope and direct-route behavior

| Surface / owner | MVP behavior |
| --- | --- |
| `BillingSettings.tsx`, `ApiEntitlement.tsx`; Billing | Replace commercial plan chooser, monthly/yearly, checkout/manage invoices, upgrade/credit purchase and referrals entry with pilot status/remaining limits. Dedicated authorized pilot summary; no fake `active` subscription, positive monetary balance or finance disclosure. Existing commercial APIs are preserved but new customer checkout is server-disabled for MVP with a clear deferred reason. Internal old-operation reconciliation stays enabled under original authority. |
| `fastlane/app.tsx`, `settings.tsx`, `data.ts`, `extras.tsx`; Root allocated shared regions | Sidebar “FREE pilot” and usage link; remove credits/plan-ended/upgrade/referral sales copy and payment requirement CTAs. `/settings/billing` can redirect/render pilot usage for old bookmarks. Commercial `/refer` is a truthful deferred destination without active journey links. Inventory deep links and all copy, not just nav labels. |
| `identity/client/settings.tsx`, settings/shared shell; Identity + Root | Keep real sign-in/up/signout, workspace empty/create/list/select/rename and essential persisted preferences already exposed. Hide invitation create/resend/revoke/accept UI, member removal/owner-transfer/advanced role controls, account deletion/admin and profile/security administration entry points from MVP navigation. Existing member roster can remain read-only if included and verified. No advanced-role model is invented. |
| Direct deferred Identity routes | Resolve to a scoped “not available in this MVP” page or safe redirect after normal authentication; no live invitation mutation from UI/deep link. Backend mutation routes stay authenticated/owner guarded; add a central product-policy guard denying new invitation/admin mutations while deferred, with narrow old-delivery/reconciliation behavior retained where required. Do not delete tables, pending evidence or old jobs. Pause new invitation dispatch deliberately; record handling of any already-submitted provider effect. |
| API settings / consumer messages | Distinguish ordinary authenticated in-app access from unimplemented API keys. Remove paid-plan API copy and subscription gates that conflict with the pilot. Do not advertise a public API flow that remains unavailable. |

Deferral removes obligations from the explicit MVP manifest, not historical requirements/evidence or backend security. Existing memberships and owner checks remain fully functional for every other domain. Essential preference screens retained in navigation require actual save/refresh acceptance; if advanced account management is hidden, its security functionality is not claimed complete.

## Migration admission and old financial data

At the inspected base canonical SQL exists through `0012_billing_resource_allocation_workspace_id_unique.sql`; `0013_publishing_capacity_evidence.sql` remains absent/unaccepted. Journal/snapshots are inherited only through `0002`. Historical 0000–0011 are immutable; 0012 has separately reviewed bytes. Metadata whole-file observations are not installed/adopted schema approval. The ratified remaining Stage C plan still requires exact source/host/target/root authority and receipt review; preserve its separate lane and all retained targets. No shortcut `drizzle push`, hand-written snapshot, fake journal advancement or production migration.

Root must allocate a new migration ordinal after reconciling Publishing's reserved 0013 and metadata admission. This plan deliberately does not pick the next free number. Additive pilot schema/model parity, tenant references, constraints and native rollback/adoption proof are required before default app runtime depends on it. Root owns journal/snapshot integration; Billing owns pilot schema; Provisioning owns its funding-source amendment. A pilot migration must not alter canonical historic bytes or “seed” paid subscriptions/credits.

Preserve billing accounts/links/subscriptions, customers, invoices, quotes, credit lots, reservations, ledger, referral records, provider events/outboxes and purchase evidence byte-for-byte except separately authorized genuine old reconciliation. Never delete, truncate, zero balances, forgive debt, replay grants, refund/cancel subscriptions or turn held financial operations into free operations to enable pilot. Retained financial hold/debt stays on its original account: independent pilot workspace grants confer no financial authority and must not settle/clear those obligations. A fraud/security suspension, if present, remains an independent denial; distinguish it from subscription eligibility. Existing-content read/export/deletion permissions remain governed by Identity and retention policy.

## Bounded implementation packages and ownership

1. **Root policy closure, then independent Sol review.** Ratify exact caps, lifetime semantics, enrollment, retained UI manifest, sponsor ceiling/provider mode and migration allocation. Amend current program/scope matrix without rewriting history. Record unresolved access as blockers and continue packages that do not depend on it.
2. **Billing producer / Luna high.** Private pilot domain/contracts/application/schema + focused native fixture, minimal pilot summary/enrollment endpoints, audit registration. Publish typed supplied-AppTx contracts and lock order. Independent Sol source/native review before consumers. Do not mutate commercial subscription logic to `return true`.
3. **Identity integration / Luna high.** Root explicitly allocates `core.ts` creation hook and essential UI/shared nav regions. Add atomic owner-slot/grant creation and explicit existing-workspace enrollment, deferred mutation/UI guards. Preserve shared auth and identity schemas. No broad Identity successor or unrelated feature package.
4. **Consumer bindings / assigned domain writers.** Root serializes shared file edits and assigns exact private runtime regions. Bind Creative/Intelligence/Relay/Publishing/Performance/Advertising to pilot contracts and genuine producer evidence. Separate provisioning sponsorship contract/implementation; coordinate quota references before producer commits. No scope acceptance from test-only injected composition.
5. **UI and native integration.** Apply shared shell/settings changes after producer DTO stabilizes. Root owns migration admission and sequential heavy tests. Sol independently reviews combined source and meaningful receipts, then Root runs real-browser/provider journeys for each included flow until the manifest is entirely accepted.

Expected central files: new `modules/billing/{domain,application,infrastructure}/pilot-*`, pilot endpoints under `app/api/billing/workspaces/[workspaceId]/pilot`, Billing client pilot panel and focused tests; Identity `application/core.ts`, client settings and focused native tests; shared `fastlane/{app,settings,data,extras}.tsx` regions; `lib/audit.ts` event registration only if needed; new migration/model/config metadata under Root ownership. Consumer runtime files are the exact ones in the findings table plus Publishing's actual service/server composition. No whole-module rewrites or migration-generator/package upgrades are justified by this plan.

## Meaningful verification and evidence

Native PostgreSQL must use a fresh explicitly verified isolated target, actual postgres-js/Drizzle/AppTx and canonical admitted schema. Root schedules heavy tests sequentially and retains raw receipts. PGlite/mocked Clerk tests support fast correctness only; skipped native tests do not count.

Required producer/Identity cases: concurrent owner third-workspace creation at cap; exact creation replay at exhausted cap; two enrollments yield one grant/no refill; changed intent conflicts; failure of grant/audit rolls back workspace/membership/operation; unsigned/foreign/member enrollment denies; bootstrap GET writes no grant; current-member read versus owner mutation; removed member and workspace-switch stale response rejection; legacy same-email actor preservation. Observe actual competing sessions/wait barriers rather than assuming Promise.all proves a race.

Required quota/consumer cases: exact cap allowed and cap+1 denied; simultaneous different jobs cannot oversubscribe; multi-meter/job/outbox/audit forced rollback; replay creates one job/hold/provider submission; forged policy/units/evidence denied; unknown timeout holds; verified failure releases; successful real outcome captures once; deletion does not refill lifetime allowance; storage/social release follows real lifecycle; positive byte growth fails when over cap; revocation denies new dispatch but genuine old lease/provider evidence settles without former-member read/dispatch authority. Assert no new commercial account/link/subscription/credit lot/ledger/payment effect from all pilot paths and before/after preservation of existing financial fixtures.

Real Clerk acceptance requires configured TEST Clerk publishable/secret keys for the same application, allowed origin/redirect URLs, actual owner and second actor/browser sessions, and a safe isolated app database. Secret values must never enter logs/evidence. Test actual native Next sign-in/up → subject provision → empty workspace → create/grant → refresh → switch → cross-workspace denied → signout/expired-session denial. Retained preferences must persist after reload. Verify browser controls hide deferred actions and direct URLs cannot invoke them. The existing `identity-provider-browser.mjs` intercepts synthetic `identity.test` network and is a deterministic harness, not this real Clerk proof. Historical real Clerk passes do not replace acceptance on the new exact source/config pin.

Real provider acceptance then exercises every included domain's actual configured default runtime and records sanitized provider correlation/evidence, persisted resulting artifact/resource, quota movement and UI refresh. Include happy path and meaningful rejection/retry/cancellation as specified per flow, using provider-safe real modes and exact authorized effects. Root must obtain supplier/sponsor authority, storage and generation configuration, Relay/research providers, social OAuth/publish accounts, ad account and real metrics/attribution authority. Missing access blocks only dependent acceptance; provider test doubles cannot turn it green. Browser fixtures must not seed fake paid subscriptions to get pilot flows through.

Final manifest records exact production/harness/migration pins, policy/hash, each included/deferred journey and observed native/browser/provider receipt. All included rows must be PASS with no failed/blocked/skipped/unverified remainder. Deferred Billing and advanced Identity rows are explicitly out of MVP, with preserved data/security and truthful UI. Typegen/typecheck/build and focused changed-source tests follow repository guidance; combined suites remain supplementary evidence, not proof of real external behavior.

## Ambiguities and recommended decisions for Root review

- Numeric amounts: no production-approved catalog exists; ratify this proposed matrix explicitly instead of treating fixtures as product authority. Recommend nonrenewing v1 to avoid hidden quota resets.
- Existing workspaces: recommend explicit owner enrollment and immutable unique grant; no automatic account links and no summary/bootstrap auto-grants.
- Scope of account administration: recommend keep sign-in/signout and essential preferences only; defer Clerk profile/security management UI, transfer/removal/invitation administration. Existing backend access fences remain mandatory and testable.
- Supplier cost: recommend one sponsored unit with exact finite amount/currency authority from real supplier offers; do not fake Stripe confirmation. Lack of a supplier protocol/key or sponsor budget is an explicit blocker requiring completion before provisioning acceptance.
- Advertising effects: require a safe real provider sandbox/test environment that truly exercises the included lifecycle; absent access is a blocker. This plan grants no live vendor-spend authority.
- Publishing and campaign limits: ratify the proposed 50 publication lifetime cap and distinct ten-slot Planning/Advertising capacities; finalize the owning lifecycle transitions before policy enablement.
- Migration ordering: Root must reconcile reserved Publishing 0013 and existing metadata admission. No new ordinal or installation authority is inferred here.

This document reports proposed work and current blockers only. No implementation, provider success, migration execution or acceptance pass is claimed.
