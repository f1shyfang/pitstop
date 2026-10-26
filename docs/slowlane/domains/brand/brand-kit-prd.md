# Brand Kit — product requirements

Date: 26 October 2026, Australia/Sydney. Product: Slowlane. Status: draft for product review; no implementation, integration, or release approval implied.

Companion documents: [technical specification](brand-kit-tech-spec.md) and [three-step implementation plan](brand-kit-implementation-plan.md).

## Problem Statement

A marketer needs one reliable place to tell Relay what their business sells, how it should sound and look, and which real assets and claims it may use. Re-entering this context for every ad creates inconsistent messaging, incorrect products, expired promotions, and unsupported claims.

The current checked-out Brand experience approximates this workflow, but browser storage is its authority. Product photos are selected without being attached to saved products; service text does not restore; pronunciation confirmation only shows a notification; website refresh does not execute. A saved-looking screen therefore does not establish shared, durable knowledge that Relay can safely consume.

## Solution

Deliver one persistent Brand Kit per workspace, accessible through the existing Profile, Products, Competitors, Demo videos, and Photos and videos tabs. Preserve the visual design. Let active workspace owners and members maintain approved business facts, products/services, voice rules, promotions, pronunciation, and usable media. Make the saved kit available to Planning and Creative as a consistent revision.

The primary journey is: enter or review business facts → describe products or service → attach usable assets → set voice and proof → review saved knowledge → create content using that revision. Manual entry must work without website extraction or AI classification.

Product scope confirmed by the user: retain the full Brand area and deliver it in three ordered steps—Reliable saved knowledge, Usable assets, and Website assistance. Products remains part of the full kit. The delivery plan below defines the acceptance boundary for each step.

### Evidence and scope assumptions

- Inspected the checked-out Brand UI, fixture data, product record, shared contracts, UI ownership, and recovery records. Also read the existing Brand PRD from pinned recovery head `91e1190b8a2fba9f8f786edbe67cf6d5ba767f54` using local Git objects. That approved historical document remains a baseline; this draft does not supersede it automatically.
- Inspected the authenticated Fastlane reference in Firefox on 26 October: [Profile](https://app.usefastlane.ai/brand), [Products](https://app.usefastlane.ai/brand/products), [Demo videos](https://app.usefastlane.ai/brand/demo-videos), and [Photos and videos](https://app.usefastlane.ai/brand/photos). Opened and cancelled Add product without saving. No uploads or account changes were made.
- The live Products form visibly contains Name, Photos, and Demo video. The replica instead contains name, description, price, and photos. This draft includes product demo association to close that observed gap; description and display price remain useful existing replica capabilities. This addition needs reconciliation with the historical Brand specification before implementation.
- The reference advertises 24 products; main image used first; demo MP4/MOV up to 100 MB/30 seconds; general JPG/PNG/WebP up to 10 MB, MP4/MOV up to 50 MB/3 minutes, and up to 20 files. These are observed UI claims, not verified upload enforcement. Demo upload was disabled in the observed session; the account's plan had ended. Its exact gating rule was not established.
- No populated live product, main-image control, successful upload, successful extraction, or downstream generation was exercised. Those behaviors below are requirements, not claims of verified reference behavior.
- “Brand Kit” means the full Brand area, with Products as a central journey. Competitor navigation stays in place; competitor records and research belong to Intelligence.

## User Stories

1. As a marketer, I want to see my workspace's saved kit, so that I know what Relay will use.
2. As a new workspace member, I want truthful empty states, so that example facts are never mistaken for my business.
3. As a marketer, I want to edit my brand name, description, and country, so that content identifies the business correctly.
4. As a marketer, I want to describe my offer, price point, and differentiators, so that content explains why customers choose me.
5. As a marketer, I want to specify buyers and niche, so that content addresses the right audience.
6. As a marketer, I want to supply reviews, figures, stock, and dates, so that content uses only supplied proof.
7. As a marketer, I want to maintain logo knowledge, colours, links, and asset notes, so that Relay follows my brand's appearance.
8. As a marketer, I want to add and remove ordered Do and Don't rules, so that captions and scripts follow my voice.
9. As a marketer, I want validation to explain empty rules, duplicates, and limits, so that I can correct my input.
10. As a marketer, I want Save and Cancel to have distinct outcomes, so that draft edits do not accidentally become approved knowledge.
11. As a marketer, I want failed saves to retain my draft, so that I can retry without retyping.
12. As a collaborator, I want conflicting edits identified, so that another member's work is not silently overwritten.
13. As a marketer, I want to save my exact promotion wording and optional last day, so that new content uses the correct offer.
14. As a marketer, I want to clear an offer or see that it expired, so that new content stops advertising it.
15. As a marketer, I want to edit and confirm pronunciation, so that generated speech says my brand correctly.
16. As a marketer, I want to attach or replace an audio pronunciation reference, so that I can demonstrate the desired sound.
17. As a marketer, I want to update my website and request a refresh, so that I can review new information without re-entering everything.
18. As a marketer, I want sourced refresh suggestions I can accept individually, so that extraction never silently replaces my decisions.
19. As a marketer, I want to choose Products or A service, so that Relay understands what I sell.
20. As a service business, I want my service description restored after reload, so that my saved offer remains available.
21. As a marketer, I want mode switching to preserve my other data, so that changing focus does not erase work.
22. As a product marketer, I want to add a product with a name, optional description, and display price, so that Relay has product-specific facts.
23. As a product marketer, I want to attach real product photos, so that ads can show the correct product.
24. As a product marketer, I want to choose and reorder the main image, so that the preferred usable photo is used first.
25. As a product marketer, I want to attach an optional product demo video, so that Relay can show that product in use.
26. As a product marketer, I want a clear missing-image state and the ability to save text alone, so that I can complete my kit incrementally.
27. As a product marketer, I want failed or pending photo uploads retained visibly, so that a saved notification never hides missing assets.
28. As a product marketer, I want to remove a product from future use, so that new content no longer promotes it.
29. As a marketer, I want upload limits before file selection and a reason for each rejection, so that I can choose suitable files.
30. As a marketer, I want private previews and upload/processing status, so that I know when media is usable.
31. As a marketer, I want to classify and correct media usage, so that logos, product photos, past ads, footage, and demos are used appropriately.
32. As a marketer, I want to detach media without destroying shared assets, so that other content is not unexpectedly broken.
33. As a collaborator, I want the same saved kit across sessions and devices, so that the team works from shared knowledge.
34. As a member of multiple workspaces, I want complete separation during switching, so that one client's facts and assets never appear in another kit.
35. As a content creator, I want outputs tied to the kit revision they used, so that later edits do not rewrite historical context.
36. As a marketer, I want unavailable integrations and plan restrictions explained, so that I understand what actually completed and what I can do next.

## Implementation Decisions

### Product behavior and acceptance

| ID | Requirement and observable acceptance |
|---|---|
| BK1 — Profile | Preserve Identity, Offer, Avatars, Proof, and Look groups and their existing fields. Save commits to server storage and survives reload and another authorized session. Cancel performs no write. Missing facts remain empty; logo text is never proof of an attached logo. |
| BK2 — Voice | Maximum 10 rules per kind, enforced server-side under concurrent writes. Trim outer whitespace; reject blank rules; compare normalized whitespace and case for duplicate detection while preserving saved display wording and insertion order. |
| BK3 — Promotion | Save exact offer wording and optional inclusive last day; clear with No offer. Show active/expired status and governing timezone. Exclude cleared/expired offers from new context. Use a workspace timezone if a shared contract supplies one; otherwise explicitly show UTC. Do not silently substitute the current actor's timezone for a shared workspace rule. Past dates save as immediately expired. |
| BK4 — Pronunciation | Text edits and audio replacement/detachment invalidate confirmation. Confirmation targets the exact current text/audio version; a stale confirmation conflicts. Text-only confirmation works. Unavailable audio cannot remain effectively confirmed. No fabricated suggested pronunciation. |
| BK5 — Website | Persist a validated HTTP(S) URL. A configured refresh runs durably with queued/running/succeeded/failed states and returns source URL/retrieval time with selectable suggestions. Applying suggestions is explicit and revision-checked; edits during extraction invalidate stale application. Failure preserves existing facts. Missing extraction configuration is unavailable, never success. |
| BK6 — Selling mode | Persist Products/A service and service description. Switching preserves both modes' data; new content receives the selected mode and its relevant offer knowledge. |
| BK7 — Products | At most 24 active products, including concurrent creation. Require a trimmed nonempty name; allow optional description and display-price text. Price is not a checkout amount. Save without media is allowed when no uploads were selected; selected incomplete uploads require retry or explicit removal before combined submission succeeds. Retried submissions cannot duplicate products. |
| BK8 — Product assets | Attach only ready same-workspace photos and at most one optional demo per product in this release. Show photo order and main image; first usable image is main. Loss/removal selects the next usable image or shows missing. Use the same demo validation as the Demo videos tab. Minimal association/order controls are required; a general product editor is deferred. |
| BK9 — Upload policy | General photos: JPG/PNG/WebP, at most 10 MiB each. General video: MP4/MOV, at most 50 MiB and 180 seconds. Demo: MP4/MOV, at most 100 MiB and 30 seconds. Maximum 20 files per selection. The byte interpretation is a proposed explicit product decision, replacing ambiguous reference MB copy; display matching units. Creative must validate actual decoded/probed content before marking ready. Pronunciation policy follows the program's 10 MiB/60-second default with an explicit supported audio allowlist before release. |
| BK10 — Media use | Support usage labels for logo, product photo, general photo/footage, past ad, demo, and pronunciation, constrained by valid media type. Manual correction works. Claim automatic sorting only when a real classification result exists. Detaching removes the Brand association; Creative governs bytes and private access. Pending, failed, missing, and revoked assets are distinct. |
| BK11 — Shared context | Expose a consistent kit revision containing facts/provenance, ordered voice rules, effective promotion, pronunciation, selling mode, active products, ordered ready assets, and product demo links. Planning/Creative retain the context used with output. Later changes affect future work; old snapshots do not promise permanent access to deleted media. |
| BK12 — Access and state | Owners and members perform normal kit work under Identity's two-role policy. Enforce membership and workspace scope on every operation and asset reference. Handle loading, empty, saving, processing, success, validation, conflict, forbidden, and unavailable states. Clear old workspace data/drafts on switch; discard late responses. Never silently import browser fixtures into a workspace. |

Look remains editable knowledge plus real asset associations. This release does not add a palette designer, font manager, or comprehensive design-token system.

### Modules and domain boundaries

| Module | Responsibility and stable interface |
|---|---|
| Brand knowledge | Profile, rules, promotion policy, pronunciation versions, revision checks, and consistent context reads. Accept workspace-authorized commands and return committed revisions or typed failures. |
| Product catalogue | Selling mode, service text, product creation/archive, limits, ordered photos, and product demo associations. Encapsulate cap and main-image invariants. |
| Brand media association | Validate intended usage against Creative's ready-asset contract; attach, reorder, replace, and detach by stable asset ID. Recheck availability when producing context. |
| Website refresh | Bounded durable extraction jobs, source provenance, suggestions, explicit acceptance, stale-result conflicts, and safe retry. External website text is data, never tool instructions. |
| Workspace Brand client | Existing tabs and modals bound to shared workspace context, truthful asynchronous states, retained drafts, keyboard access, and stale-response protection. |
| Downstream context adapter | Provide the same revision to Planning and Creative through a reviewed public contract; avoid direct cross-domain table access. |

Identity owns authentication, workspace membership, database/transaction helpers, audit, and workspace client context. Creative owns bytes, upload/probe lifecycle, media policy, and private previews; Brand owns semantic associations. Intelligence owns competitors and research. Billing owns actual entitlements; the observed expired account is not a hardcoded restriction for all workspaces. Relay chat orchestration is separate; do not promise chat-based edits until integrated.

Persist workspace IDs on all kit records and associations; use stable product/asset IDs, revisions, and archive state. Facts and extracted suggestions carry provenance. State changes and safe audit metadata commit together. API contracts use the existing workspace-scoped response/error conventions, bounded validated input, retry-safe creation, and conflicts for stale writes. Technical specification defines exact DTOs and field-size limits before implementation.

Extraction must reject private/local network destinations, validate redirects and resolved destinations, and bound fetch duration, response size, and extracted text. Render text safely and keep credentials/raw provider errors out of responses and audit. If these guarantees cannot be met, refresh stays unavailable while manual entry works.

### Delivery and acceptance gates

#### Step 1 — Reliable saved knowledge

Outcome: a workspace can maintain a shared, durable description of its business before adding media or website assistance.

- Deliver profile and proof fields, voice rules, products/services, and promotions: BK1–BK3, BK6, and the text/archive portion of BK7.
- Include text-only pronunciation and confirmation from BK4, plus website URL editing from BK5.
- Establish revisioned context from BK11 and all access, conflict, draft retention, and asynchronous-state requirements in BK12. These guarantees apply throughout all three steps.
- Acceptance: saved data survives reload and a second authorized session; concurrent limits and stale-edit conflicts work; expired offers are excluded; workspace switching and membership loss cannot disclose or save another workspace's data. New workspaces contain no fixture facts. Verify the available text context through the shared consumer contract.

#### Step 2 — Usable assets

Outcome: the kit contains real, usable media associated with the correct brand or product.

- Deliver product photos, main-image selection/order, optional product demo videos, and pronunciation audio: media portions of BK4/BK7 and BK8.
- Deliver Demo videos and Photos and videos with upload limits, processing status, private previews, manual usage classification/correction, and detachment: BK9–BK10.
- Extend BK11 context with ready media and pronunciation versions. Preserve Step 1's access and revision guarantees.
- Acceptance: actual upload, measured validation, processing, and authorized private preview work through Creative. Failed/pending uploads remain visible; unusable or foreign-workspace assets cannot enter context; main-image fallback and confirmation invalidation work. A mocked ready asset does not establish real upload acceptance.

#### Step 3 — Website assistance

Outcome: a marketer can refresh business knowledge from their website and approve the resulting changes.

- Complete BK5 with safe, durable website extraction, visible job status, source provenance, individually selectable suggestions, revision-checked acceptance, and retry/failure handling.
- Acceptance: a configured extractor produces sourced suggestions; approved facts change only after explicit acceptance; stale suggestions conflict; failures preserve the current kit; unsafe destinations and redirects are rejected. Verify accepted changes appear in the next revisioned context.
- Automatic media classification remains optional; Step 2's manual classification is sufficient.

Each step requires its relevant automated checks and signed-in browser journeys before acceptance. Full Brand release additionally requires actual Planning/Creative consumption of the saved revision and the combined journeys across all three steps. Record blocked criteria explicitly; the full feature is incomplete while required media or extraction acceptance remains blocked. Integrated release is a gate across the three steps, not a fourth delivery step.

These are scope slices, not authorization to bypass the existing recovery/integration gate. Preserve domain ownership and reconcile the product-demo addition, general video 180-second limit, and past-ad type policy with Creative before implementation.

## Testing Decisions

Proposed coverage below is for product review. Test observable behavior and invariants, not private helper structure. Use existing Brand branch domain/route/native PostgreSQL suites and Creative association/upload-helper suites as prior art; recovery records establish historical evidence only. The current checkout does not contain that complete integrated suite.

- Knowledge tests: field Save/Cancel, trim/dedup/order and concurrent rule cap, exact promotion text, inclusive end-of-day/timezone boundaries, clearing/expiry, and pronunciation version invalidation.
- Catalogue tests: mode and service restoration, concurrent 24-product cap, retry-safe creation, archive effects, first usable main image, media loss, and one optional product demo with correct policy.
- Association/upload tests: real ready-state contract, tenant/type mismatch rejection, pending/failed/revoked assets, attach/detach/reorder, partial batch failures, file-count/byte/duration boundaries, and independent measured content validation. Test image and video past-ad policy separately once ratified.
- Refresh tests: public/private destination and redirect boundaries, bounded failures, job retries, source provenance, explicit partial acceptance, stale results, and unchanged approved facts after failure.
- API/native database tests: two actors/two workspaces, nonmember access, membership removal during writes, atomic audit/rollback, stale revisions, concurrent caps, and no foreign asset references. Use an isolated development database and actual shared transaction contracts.
- Browser journeys: start with an empty workspace; save profile/rules/service/product; reload and use a second authorized session; upload photo/demo/audio; reorder/remove; observe conflicts/failures; switch workspaces while requests are pending; verify keyboard operation, focus, labels, and small-screen usability.
- Consumer acceptance: create controlled content from a known kit revision, inspect its retained context, then change/archive knowledge and prove only subsequent context changes. Test expiry between kit read and generation-context capture.

Deterministic adapters test failure behavior; separately record actual storage upload/probe/private-preview and configured extraction acceptance. Do not count skipped, unavailable, or historical tests as a current integrated pass. No tests were executed for this documentation-only draft.

## Out of Scope

- Implementing competitor discovery, ad intelligence, campaign planning, content generation, chat orchestration, publishing, billing, or paid ads.
- Brand redesign, new navigation, multiple kits within one workspace, font licensing, exportable design systems, or general document management.
- Full product editing, commerce inventory, checkout pricing, SKU variants, catalogue import, or automatic migration of fixture/local browser data.
- Guaranteeing that customer-provided proof is independently verified, or that generative output always obeys instructions without downstream validation.
- Automatic classification as a release dependency; changes to completed content when a kit changes; permanent media availability.
- Production migrations, deployment, or declaring historical branch work accepted.

## Further Notes

Success measures should be collected from release: completion rate from empty kit to saved usable context; time to first product/service plus usable asset; save/upload/refresh failure rates; successful reload/session persistence; and fraction of newly generated outputs retaining a kit revision. Propose a post-launch baseline before setting conversion targets. Release invariants are zero demonstrated cross-workspace access, no false save/upload success, and complete pass evidence for each in-scope acceptance ID.

Confirmed product decision: full Brand scope delivered in the three steps above. Open decisions before implementation: approve module/test boundaries; reconcile the product-linked demo with the historical specification; ratify image/video past-ad usage; settle public MB versus MiB policy and exact audio formats; confirm workspace timezone authority and real entitlement rules. These are explicit product/contract decisions, not reasons to fabricate working behavior.

Related repository evidence: [product record](../../../../apps/web/PRODUCT.md), [current UI](../../../../apps/web/src/components/fastlane/brand.tsx), [shared contracts](../../shared-contracts.md), [UI ownership](../../ui-ownership.md), [Brand recovery record](../../recovery/received/brand.md), and [independent recovery audit](../../recovery/audit-identity-brand-creative.md). Existing pinned Brand PRD is available from the recovery Git head identified above; it is not overwritten by this draft.
