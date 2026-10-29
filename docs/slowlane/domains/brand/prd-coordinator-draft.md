# Brand & Product Knowledge PRD

Status: independently reviewed, PASS to specification (see prd-review.md). Planning only; root GO required for implementation.

## Evidence and responsibility

Inspected program tip bc2f4426d7b55172766a30c00f1feadcfa938357: docs/slowlane/program.md, domain-brief.md, apps/web/AGENTS.md, src/components/fastlane/{brand.tsx,data.ts,app.tsx}, users schema and API. UI evidence below describes existing code, not a live browser verification. Retain Next.js App Router, Clerk, Drizzle and PostgreSQL/Neon. One brand profile per workspace initially. Own knowledge about the business; Intelligence owns competitors even though their tab sits under Brand. Creative owns media bytes, upload processing and library; Brand owns associations and intended usage.

## Journeys and acceptance

| Existing journey | Required behavior and acceptance |
|---|---|
| /brand: click field, edit modal, Save/Cancel | Persist an allowlisted field to authenticated workspace; Cancel does not write. Reload and another authorized session show saved data. Failed save keeps draft and gives actionable error. New workspaces start empty, without HarbourHack fixtures or claims of stored logos. |
| Identity, Offer, Avatars, Proof, Look field groups | Preserve existing editable labels: Name, What you do, Country, What you sell, Price point, Why they choose you, Who buys, Niche, Reviews, Figures, Stock and dates, Logo, Colours, Other links, Assets. Treat proof as user-provided claims, never independently verified. Logo/Assets prose is descriptive knowledge, not proof of uploaded media. |
| Tone and voice Do/Don't add/remove | Persist ordered unique trimmed rules, at most ten per kind; server enforces limits even with concurrent clients. Empty and duplicate inputs produce clear results. |
| Current promotion Save offer / No offer | Save exact text with optional last-day date; clear removes current promotion from downstream context. Expired offers are visible as expired and excluded from new-generation defaults. |
| How Relay says your names: Yes / Edit / Record | Store text and explicit confirmation; editing invalidates prior confirmation. Record associates a real ready audio asset, with upload failure/unavailable state; file selection alone never means uploaded or confirmed. Replace hardcoded harbourhack heading with saved brand name. |
| Website Edit / Refresh brand profile | Persist validated HTTP(S) URL. Refresh requires a configured safe website extraction adapter. Without it show unavailable; no simulated success. Successful extraction produces reviewable suggestions, never silently overwrites user facts. Accept selected suggestions explicitly, rejecting stale revisions. |
| /brand/products: Products / A service | Persist selling mode and service description; switching mode retains existing products and description. Restore description after reload, unlike current write-only localStorage blur handler. |
| Add product name/description/price/photos; Remove | Persist at most 24 active products. Keep price as display text, not a payment amount. Save only selected ready same-workspace asset associations; retain draft on failure. Removal archives product and removes it from future context while existing creative snapshots stay reproducible. |
| /brand/demo-videos and /brand/photos: upload, preview, remove | Integrate real Creative upload flow; associate only verified ready assets. Demo validation must enforce MP4/MOV, <=100 MiB and <=30 seconds server-side before ready association. Photos/video limits and allowed types come from Creative contract and appear before selection. Current silent 10 MiB skip must disappear. Remove detaches association, never deletes shared bytes. |
| Product Main image and media sorting promised in copy | Select/reorder image associations so first ready product image is main, with explicit control and visible status. Classify usage manually (logo/product/photo/footage/past-ad/demo/pronunciation); do not claim Relay sorted anything without an actual provider result. |

## Boundaries and quality gates

Competitor CRUD and intelligence research remain Intelligence-owned; request explicit frontend seam ownership rather than modifying their logic. Relay changes use the same authenticated application services, with visible user confirmation for extracted suggestions. No AI generation, purchase or publication is part of Brand. Guidelines are text (including Colours); no new palette designer is required.

Every read/write/asset reference must enforce current server-resolved workspace membership. Member reads and editor/admin writes are proposed pending Identity roles. Loading, empty, saving, conflict, invalid, permission denied and provider unavailable states must be distinguishable. Switch workspace clears cached records and drafts; late responses from previous workspace cannot render. No automatic import of browser-global fixture/localStorage data.

Acceptance verification: two-workspace authorization matrix; reload persistence; concurrent rule/product caps; stale edit conflict; promotion expiry around timezone midnight; upload invalid/pending/failed/cross-workspace cases; refresh unavailable/failure/suggestion acceptance; cancel/draft preservation; no fixture claims in new workspace. Provider-dependent criteria remain blocked until real credentials and Creative upload integration exist. No production database changes or external effects in verification.

## Dependencies and open decisions

Identity must finalize actor/workspace resolution, roles, DB/error/client contracts and migration integration. Creative must supply ready-asset lookup, safe private preview, upload/probe contracts and detach/deletion behavior. Root must assign frontend ownership and extraction/provider ownership, confirm workspace timezone semantics and approve shared snapshot contract. No configured provider credentials or isolated cloud test database have been verified. Migration reservation is 0003, not permission to apply it.
