# Brand Kit source and coverage inventory

Planning-only, 26 October 2026 (Australia/Sydney). Author `/root`. No application source changed, integrations executed or migrations applied.

## Source baseline

- GitHub default `MichaelF/copy-webapp-template`: `eaae7b4b8094db91cfeb40950d5f0081ae82d206`, an older template missing requested domain documents.
- Published application baseline `main`: `61486fb99e470f2a72a39458cdc6be040989d7d4`. Planning branch `MichaelF/brand-kit-planning-20261026` starts here. This is published source, not a claim that deployment is built from that exact commit.
- Brand evidence `MichaelF/slowlane-brand`: `91e1190b8a2fba9f8f786edbe67cf6d5ba767f54`, runtime `6ef23b1ccb7881a88ee68d87336e3164ec075e59`.
- Recovery/contract evidence `MichaelF/slowlane-recovery-integration`: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`.
- Creative evidence `MichaelF/slowlane-creative`: `02b8757b0320bf94a5392846c8d8b42bd92e85c5`; source/test `6dc473882e8605fa31f29f0bbd729002d6bdd51e`.
- Identity evidence `MichaelF/slowlane-identity`: `c302c961427fec38ff9d6ec7c6bf8ffb72294ab7`.

No `brand-kit-prd.md`, `brand-kit-tech-spec.md`, or `brand-kit-implementation-plan.md` seed exists in the inspected main, Brand or recovery trees. Existing `docs/slowlane/domains/brand/{prd,tech-spec,implementation-plan}.md` are broader Brand seeds, not previously approved Brand Kit artifacts.

Read `apps/web/AGENTS.md`, `apps/web/PRODUCT.md` at main; no root AGENTS found. Next.js guide requirement applies before implementation. Read recovery branch `docs/slowlane/{domain-brief,shared-contracts,program,handoff}.md`, recovery status/verified/audit and Brand received handoff. Historical GO/model/implementation instructions are evidence only and do not enlarge this assignment.

## UI evidence

Cloud browser read-only observation of `https://slowlane-zeta.vercel.app/brand` and `/brand/products` on 26 October 2026: Profile shows Identity/Offer/Avatars/Proof/Look, Do/Don't, current promotion, pronunciation Yes/Edit/Record, website edit/refresh. Products shows Products/A service, Main image copy, 0 of up to 24, Add product modal with name/description/price/upload. Modal opened without submitting; no data saved. No product override editor is present. Also inspected main `apps/web/.impeccable/review/brand-desktop.png` (historical screenshot, old Senna branding); live UI says Relay. Source inspection covers remaining media behavior, not a claim of live upload tests.

## Evidence keys

E1 main `apps/web/src/components/fastlane/brand.tsx`: Profile, Rules, Products, MediaUpload.
E2 main `apps/web/src/components/fastlane/data.ts`: brandFields, brandTabs; `ui.tsx`: useStored; `app.tsx`: UploadArea.
E3 Brand `apps/web/src/modules/brand/domain/{model,media}.ts`; application `{brand-service,brand-media-service}.ts` and `brand-repository.ts`.
E4 Brand `presentation/{http,runtime}.ts`, `client/{brand-client,brand-workspace,creative-media-upload}.tsx` (upload helper uses .ts); actual route tree `/api/brand/[workspaceId]/...`.
E5 Brand infrastructure schema/media-schema, repositories, creative-ready-association-adapter; canonical `apps/web/drizzle/0003_brand.sql`.
E6 recovery `docs/slowlane/recovery/audit-identity-brand-creative.md`, `received/brand.md`, `2026-10-26-verified.md`; Brand recovery-handoff and past-ad-policy-handoff.
E7 recovery shared-contracts/program; Creative `infrastructure/brand-media.ts`; Identity contracts. Read via `git show <pinned-ref>:<path>` to avoid changing implementation lanes.

## Coverage checklist

All rows must be traced through PRD → spec → plan; checked means inventoried, not implemented.

| Check | Feature/subfeatures | Published main behavior | Branch evidence / unfinished scope | Dependency / PRD |
|---|---|---|---|---|
| [x] | Identity: name, what you do, country | editable local text | 15 typed fields/provenance, revisioned persistence E3 | Identity; BK1 |
| [x] | Offer: what you sell, price point, why choose; audience: who buys, niche; proof: reviews, figures, stock/dates | local fields, no verified proof | E3 bounded field model; retain provenance, never fabricate proof | Brand; BK1 |
| [x] | Look: logo, colours, other links, assets | text descriptions including Navy; logo claim is fixture | legacy strings + Creative associations; structured palette new | Creative; BK2 |
| [x] | Tone: add/remove Do/Don't, cap 10 each, duplicates | local arrays | normalized rules E3; per-product replacement new | Brand; BK3 |
| [x] | Promotion: exact text, optional expiry, clear | local save/clear | expiry/context/timezone E3; product override new | Identity preferences; BK4 |
| [x] | Pronunciation: text/edit/confirm/audio | confirm/select toasts only | persisted fingerprint/audio E3/E4; product scope new | Creative private audio; BK5 |
| [x] | Website edit/refresh/suggestion acceptance | refresh unavailable toast | durable extractor/jobs, bounded name/whatYouDo suggestions | safe fetch/runner; BK6 |
| [x] | Products/service: create/list/archive, name/description/display price, cap24, mode retention | create/remove local; cap copy unenforced; service blur storage | persisted products/photo manager; no product edit endpoint or overrides | Brand; BK7 |
| [x] | Product kit overrides/reset/inheritance/preview | absent | new explicit field/collection override semantics | Brand; BK8 |
| [x] | Asset attach/classify/detach/order/main/fallback/private preview | local data URLs; product photo not persisted | ready versioned association adapter; general association UI unfinished | Creative owns bytes, quota, lifecycle; BK9 |
| [x] | Demo media | advertises MP4/MOV100MB30s; local10MB previews | actual policy/probe/storage acceptance open | Creative; BK10 |
| [x] | Consumers: Relay, Planning, Creative, remix, outbound | copy promises consumption; no durable snapshot main | context read exists, product versioned resolved DTO new | consumer adapters owned by respective domains; BK11 |
| [x] | Versioning/history/retries/conflicts/permissions/errors | localStorage and toasts | aggregate revisions/receipts implemented branch; immutable kit history new | Identity/Postgres; BK12/BK13 |

## Boundaries and outstanding evidence

Ten domains retain program ownership: identity, brand, intelligence, planning, creative, publishing, advertising, performance, billing, provisioning. This item owns Brand Kit knowledge/resolution; Brand broader extraction/product CRUD are reused seams. Competitors/research remain Intelligence; media bytes/probes/storage/quotas remain Creative/Billing; generation remains Creative; Relay orchestration Planning. LinkedIn Outbound Generator is a separate planning item and consumes a contract only; no outbound workflow or LinkedIn publishing is implemented here.

Recovery audit admits reviewed Brand source, not domain completion: latest native bound-route/full integration UNRUN, real storage/probe/quota acceptance open, signed-in workspace switching open. Past-ad policy currently VIDEO_MIMES. General image/video upload and past-ad wording do not establish a connected image-to-past-ad association flow. This plan proposes explicit image+video support only after Creative policy ratification and tests; until then unsupported image past ads remain unavailable. Brand media detachment never deletes shared bytes. Additive Identity service/audit drafts and Creative distribution drafts are not approved available APIs. No historical test result is a new pass in this task.

## GitHub backlog reconciliation

Read current issue search on 26 October 2026 (issues are mutable, not commit-pinned): #3 Brand backend acceptance matches the recovery gaps; #17 Brand Kit Onboarding proposes PDF/website extraction of product/audience/voice/visual identity; epic #15 places onboarding before generators; #18 industry/PR safeguards and #21 MCP are separate features. #23 LinkedIn Outbound Generator explicitly makes Brand selection post-MVP and requires manual context to work without Brand. This plan publishes a future consumer seam only, not a new mandatory outbound dependency.

| Backlog item | This planning disposition |
|---|---|
| #3 persistent brand/product editing and versioned media | Reuse reviewed lane candidate; require fresh combined acceptance, not duplicate implementation. |
| #17 website review/correction | BK6 reuses current bounded name/whatYouDo suggestions. Wider audience/voice/visual extraction is future onboarding scope, not falsely counted complete. |
| #17 PDF import | Explicitly deferred to a separate onboarding slice: no PDF upload/parser/source-document lifecycle exists in inspected Brand code, and this item focuses saved kit management/overrides. Manual entry is available. Completion of this Brand Kit item does not close #17. |
| #18 industry template/PR checks; #21 MCP | Outside this item; consume snapshots only through their own reviewed boundaries. |
| #23 outbound | Optional future snapshot adapter; manual-context MVP remains independent. |
