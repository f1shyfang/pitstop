# Paid Advertising PRD

Status: planning artifact; implementation is not authorized until the program coordinator sends GO.
Owner: Advertising domain (branch `MichaelF/slowlane-advertising`).
Migration reservation: `0008` (owned exclusively by Advertising).

## Product intent

Let an authenticated workspace organize paid-media accounts, campaigns, ad sets, ads, and planned budgets, then review and explicitly authorize a launch through a configured provider. The domain records durable operational state and provider-reported outcomes. It must never represent a draft, simulated action, or unavailable integration as a live campaign.

Paid advertising executes a broader marketing plan. Planning owns overarching campaign strategy; Publishing owns organic distribution; Creative owns source assets; Performance owns reporting, attribution, and optimization. Advertising may reference their stable contracts once the coordinator publishes them.

## Current UI evidence and mapping

Reviewed the product UI at program tip `bc2f4426d7b55172766a30c00f1feadcfa938357`. Existing UI is a Next.js client application under `apps/web/src/components/fastlane/`.

| Existing UI | Current behavior | Advertising product implication |
|---|---|---|
| `settings.tsx`, Integrations branch for `/settings/integrations/ad-account` (around lines 896–906) | “Meta ad account” says Relay runs paid posts from it, but shows only “Connect a Meta ad account / Available on paid plans” and a See plans link. | This is a placeholder, not a connection. Replace/extend only with coordinator-approved shared UI ownership. Show honest connection status and account selection when a real adapter is configured; otherwise explain setup requirements. |
| `settings.tsx`, Integrations overview (around lines 934–945) | “Ads” lists a Meta ad account and links to the placeholder. | Preserve discoverability and map the account card to the durable account-management surface. |
| `strategy.tsx`, campaign planner (around lines 280, 387–405, 430–461) | Planner offers Organic posts / Paid ads / Both. Its account step only displays a TikTok checkbox and “Connect another account”; the review displays audience, angles, channel, format, pace. Saving gives a local-only toast “Campaign draft saved locally.” No paid budget, ad-set/ad setup, provider status, or launch action exists. | A Paid ads or Both choice must not imply setup, spend, or launch. Preserve a reference to the overarching planning campaign when a reviewed contract exists; create paid execution entities only through an explicit workflow. |
| `app.tsx`, Home metrics (around lines 396–403) | “Ad spend this week” is hard-coded as “None” with “No ads running. Relay can add them to a campaign.” | Replace with a workspace-scoped, provider-sourced amount and period once reporting is available; otherwise show unavailable/unknown, not zero or a fabricated value. Shared UI change needs assignment. |
| `extras.tsx`, Radar (`/radar`) and `studio.tsx` | Radar says it shows competitor ads on Meta; Studio includes competitor ad inspiration. | These are research/inspiration surfaces, not this domain’s account or delivery records. Do not treat competitor ads as workspace ads. |

**UI scope boundary:** this PRD maps actual UI and requests product integration points. The domain branch may own `apps/web/src/modules/advertising/` and `apps/web/src/app/api/advertising/`, plus this docs directory. Shared UI files above remain coordinator-owned unless explicitly assigned. No UI is changed by this PRD.

## Users and key jobs

- Workspace owner or marketer: connect a supported ad account, inspect its connection health and selected business/ad account, and disconnect it.
- Marketer: create a paid campaign associated with a planning campaign where available; define objective, status, schedule, and a total or daily budget with currency.
- Marketer: organize ad sets by audience/placement/schedule and ads by creative reference, copy, and destination.
- Authorized operator: validate a launch, review the exact provider, account, campaign, ad sets, ads, budget, and schedule, then confirm the launch.
- Workspace member: distinguish local draft state, submitted provider operation, confirmed provider state, and provider-reported spend.

## Scope

### In scope

1. Workspace-scoped ad account records for supported providers, provider account identifiers, display metadata, connection state, and last successful sync. Secrets/tokens must be held by a real secure integration mechanism, never exposed to browser clients or stored as plaintext in domain rows.
2. Paid campaigns, ad sets, ads, their parent relationships, and references to shared planning/creative objects when contracts are settled. Support provider IDs and a local lifecycle status that does not claim provider success prematurely.
3. Budget intent with currency, amount, period/type, and owner. Distinguish planned budget from provider-confirmed budget and actual provider-reported spend. No charge, credit deduction, or billing entitlement is inferred.
4. Draft, review, launch validation, explicit confirmation, launch attempt/result, and safe retry/idempotency behavior.
5. Provider capability/status reporting. When credentials/adapters are missing, account connection and launch actions must clearly report unavailable/configuration-required state.
6. Workspace isolation and role-checked operations based on authenticated membership, never a browser-selected workspace alone.
7. Migration `0008`, exclusively reserved to this domain. Shared migration configuration and journal integration must follow Identity’s contract and root’s serialized migration convention.

### Out of scope

- Organic posts, social account provisioning, strategy generation, creative generation/storage, competitor research, analytics/attribution, optimization, subscriptions, credit usage, or workspace/auth implementation.
- Implementing a Meta, TikTok, or other provider adapter before provider and credential configuration are verified.
- Live launch, publication, purchase, or spend during development/verification.
- Claiming any live integration based only on an internal provider interface.

## Launch safeguards

A launch may be attempted only after all of the following are true:

1. The actor is authenticated, belongs to the target workspace, and has the required launch permission under Identity’s finalized role contract.
2. A real configured provider adapter and healthy connected ad account exist. If not, block the action with a precise reason.
3. Campaign, ad sets, ads, creative references, destination, provider requirements, currency, budget, and schedule pass bounded validation.
4. A final confirmation screen displays provider, account, campaign, all ad sets/ads, total and daily caps if applicable, currency, schedule, and any provider-defined objective. User confirms this exact snapshot.
5. Duplicate submissions are idempotent or safely detected; errors remain visible and do not transition records to launched.
6. The result is called launched/active only after provider confirmation. Pending, rejected, failed, or unknown outcomes remain distinct.
7. Development and verification never call a live launch endpoint or spend money.

Budgets are guardrails, not proof of actual charges. Do not silently translate currency, reset a cap, auto-launch, or change a confirmed provider budget.

## Data and behavior expectations

- Every owned record is workspace scoped. Provider IDs are unique within provider/account context and preserve workspace isolation.
- Preserve local draft state through validation errors. Status transitions are explicit and auditable; deletes/disconnects cannot erase evidence of prior launch attempts.
- Store timestamps in a consistent server-side representation and expose timezone-aware schedule semantics.
- Provider sync is authoritative only for the fields it actually returns. Missing metrics are unknown, not zero.
- Do not fabricate account lists, campaign results, spend, reach, or delivery status.
- External API failures and stale sync state are actionable and visible; retries must not duplicate provider campaigns.
- Keep planning campaign association optional until Planning publishes its shared contract; do not duplicate the Planning campaign aggregate.

## Shared contracts required before implementation

Root has identified Identity, Creative, Planning, and Billing shared contracts as pending. Advertising must not invent substitutes.

- **Identity:** server-only DB access; authenticated actor/workspace context; membership/role checks; error envelope; validation and workspace-safe persistence.
- **Planning:** stable planning campaign reference and the meaning of the Paid ads / Both intent.
- **Creative:** stable creative/media asset reference and readiness/approval semantics for ad placement.
- **Billing:** whether paid-ad launch is ever billable in application credits/entitlements. Do not deduct or gate beyond current UI’s stated plan placeholder until settled.
- **UI ownership:** explicit assignment for integration settings, planner, and Home spend metric wiring. Advertising branch owns its module/API and domain docs only until assigned.
- **Provider configuration:** root must identify supported provider(s), safe secret-storage method, and test credentials/sandbox, if any. Without this, live connection and launch acceptance criteria remain blocked, not simulated complete.

## Acceptance criteria

1. A workspace member can list only their workspace’s ad accounts, campaigns, ad sets, and ads; another workspace’s identifiers cannot be read or mutated.
2. Authorized users can persist and retrieve paid campaign, ad set, ad, and budget drafts with validated parentage and workspace ownership.
3. Campaign records can reference a Planning campaign and ads can reference Creative assets once those shared contracts are published; missing references are rejected or left explicitly unattached, never shadow-copied.
4. The UI shows provider/account readiness and draft versus launch status accurately. Unsupported or unconfigured providers present an explicit unavailable/configuration-required state.
5. Launch is blocked for invalid or incomplete records, missing permission, missing adapter/account, and absent final confirmation. No action is labeled launched until provider success is confirmed.
6. Duplicate launch submissions do not create duplicate provider entities; provider errors are inspectable and retryable without losing draft data.
7. Planned budget, provider-confirmed budget, and provider-reported spend are separate. Unknown spend is not rendered as zero or “None.”
8. Migration ownership stays within prefix `0008`; no production database is migrated.
9. Existing UI integration points are updated only after shared UI ownership is assigned; localStorage/toast-only campaign saving is not described as persistence.
10. Provider-dependent criteria are reported blocked when credentials or a verified sandbox are unavailable.

## Risks and unresolved decisions

- Product UI mentions Meta, but program policy says provider and credentials are unspecified. Meta is therefore a visible product intent, not a verified or authorized integration.
- “Relay runs paid posts” and “add them to a campaign” may suggest functionality the current UI does not implement. Account connection and launch must remain explicit and reviewable.
- Launch permission names and role capabilities depend on Identity.
- Planning and Creative contracts may change the local relationship and validation model.
- The current “available on paid plans” text requires Billing/entitlement clarification before replacing it with an actual gate.
