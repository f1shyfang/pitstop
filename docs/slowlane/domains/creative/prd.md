# Creative Production PRD

Status: final authoring draft, awaiting independent PRD review. This document does not authorize implementation.

## Authorship and evidence

Fresh authoring pass: GPT-6.1 Sol, medium reasoning, as assigned by the coordinator for this planning agent. The coordinator-authored PRD was input, not a previously Sol-authored or approved artifact. This pass independently inspected `docs/slowlane/program.md`, `docs/slowlane/domain-brief.md`, `apps/web/AGENTS.md`, and the actual `studio.tsx`, `data.ts`, and `app.tsx` under `apps/web/src/components/fastlane/`. Source commit: `bc2f4426d7b55172766a30c00f1feadcfa938357`, confirmed as checkout HEAD. Evidence is source inspection; no browser, provider, or database execution is claimed. Prior review findings supplied by the coordinator are incorporated below; their incorporation does not constitute independent approval of this revision.

Preserve the current visual design, Next.js App Router, Clerk, Drizzle, and PostgreSQL/Neon. Creative owns migration reservation `0006` and its assigned module/API/document paths. Shared frontend edits require coordinator assignment. The sequence remains PRD review, technical specification, specification review, implementation plan, then coordinator GO.

## Product outcome and scope

An authenticated workspace member can prepare and save creative inputs, upload and organize real media, approve a server-priced generation request, return to durable progress, and preview/download verified output. Captions, scripts, variants, feedback, media sets, and persona drafts survive reloads and workspace switches. A new workspace starts with real empty states; current fixture posts, curated sets, trend counts, prices, balances, and account names are never silently imported as customer records.

Creative owns production assets, media-library organization, generation jobs, scripts, variants, and personas. Planning owns campaign briefs and Relay orchestration. Intelligence owns research evidence and inspiration rights/provenance. Brand owns brand/product knowledge and source assets. Billing owns prices, credit settlement, storage limits, and entitlements. Publishing and Advertising own placements and execution; scheduling an existing creative delegates to Publishing.

## Existing journeys and required behavior

| Journey | Source evidence | Required product behavior |
|---|---|---|
| `/studio` overview | Composer; competitor, format, trending and latest shelves; local posts | Latest comes from the active authorized workspace. Composer records validated creative intent through Planning/Relay and leads to explicit quote approval before generation. Research shelves use authorized Intelligence evidence or honest empty/unavailable states. |
| `/studio/create` | 46 catalog entries, search, ready/needs filters, fixture estimates | Retain catalog discovery with stable format keys and distinct AI image/video modes. Availability reflects configured capabilities, entitlements, and actual prerequisites. Unsupported formats stay visibly unavailable. Catalog estimates are labeled estimates; approved price comes from Billing. |
| `/studio/create/:slug` | Blank/remix slideshow; script/prompt; brand mention; upload prerequisites; language, duration, caption style; AI model, ratio and image reference; disabled Generate | Persist versioned input/script drafts, validate only fields supported by that format/mode, obtain a server quote, approve once, submit idempotently, and display durable job progress and actual results. Reject unknown format/mode rather than falling back to slideshow. Offer only configured model/format combinations. |
| `/studio/library` | Format/status/search, Show more, upload, local name-only sets, curated-set buttons | Workspace-scoped search and bounded pagination; actual storage usage; validated persistent uploads; create, inspect, rename, update ordered members, and archive/delete sets subject to dependencies. Slideshow/video type constrains allowed members. Curated sets require a real authorized source. |
| Post detail | Local caption save/delete; temporary feedback; placeholder preview, download, edit and schedule | Persist caption/script revisions and feedback with conflict handling. Preview/download resolve actual authorized media. Edit/Make changes opens a draft or new variant; existing completed variants remain immutable. Delete archives safely and checks placement/job dependencies. Schedule delegates to Publishing and displays its placement summary. |
| `/studio/influencers` | Name, gender, age 18–60, ethnicity, details; generate/upload/gallery source; four-step indicator, only first and blocked second behavior | Save persona drafts and selected real source. Separately quote/approve generated base image and training. Inspect verified base image before training approval. Resume durable training status; ready only after verified completion. Coordinator must assign frontend ownership for the unfinished later steps. |

The existing Edit/Make changes entries are integration points for script and variant editing; the source does not contain a dedicated script editor. Scheduled/Posted are Publishing projections. Building/Failed reflect actual jobs. Ready means verified output is durable and accessible, not that a request was accepted by a provider. Replace hardcoded `610`, plan-ended, storage and shelf counts with current authorized data.

## Input, remix, and media requirements

Every generation saves an immutable input snapshot identifying format/mode, supported options, prompt/script revision, brand/product/brief versions, persona version where used, and all referenced media. A derived variant records its parent without overwriting it. Unsupported controls must be hidden, disabled with a reason, or rejected consistently by the server.

A remix selection must carry the stable authorized Intelligence source ID, source version, provenance and permission/access terms. A preview index, thumbnail, displayed title, or arbitrary browser URL is insufficient. A media selection carries stable workspace asset IDs and versions; a set selection carries stable set ID/version and an explicit ordered snapshot of member asset IDs/versions. Changing a source, set membership/order, source permission, or any generation-affecting input invalidates the existing quote and requires fresh approval. Authorization and availability are rechecked at submission; missing, archived, foreign-workspace, or revoked references block dispatch. The builder must let users select these actual sources and set members; the current preview-only picker and name-only sets do not satisfy this requirement.

| Upload context | Allowed verified media and maximum size |
|---|---|
| General library, Composer attachment, or custom media | JPG, PNG, WebP images up to and including 10 MB each; MP4 or MOV videos up to and including 50 MB each |
| AI reference, persona upload/gallery base image, product-image prerequisite, slideshow member | JPG, PNG, WebP images only, up to and including 10 MB each |
| Generic source-video prerequisite | MP4 or MOV videos only, up to and including 50 MiB each |
| Brand demo (`demo_video`) | MP4 or MOV only, up to and including 100 MiB and 30 seconds |
| Brand pronunciation (`pronunciation_audio`) | Verified supported audio MIME/container only, up to and including 10 MiB and 60 seconds; private versioned ready media |

Use one documented byte convention consistently in client copy and server validation; the technical specification must define it. Client file filters are convenience only. Server verification must inspect actual stored bytes, container/type and decodability, enforce byte limits and context-specific image/video restrictions, and reject mismatched/spoofed content. Files remain unavailable as generation inputs or downloadable ready assets until verification succeeds. Verify storage ownership and quotas server-side, including concurrent uploads; failed/incomplete uploads cannot consume durable library slots indefinitely. No browser-supplied arbitrary URL fetch is permitted. Generated outputs also require verification before ready status and settlement eligibility.

## Approval and proposed credit policy

The following policy is proposed for coordinator/Billing ratification, not a settled Billing contract:

1. Obtain an expiring server quote bound to actor/workspace, operation, immutable input versions/references, selected capability, entitlement, and price.
2. After explicit approval, reserve the quoted credits before any generation dispatch. Reject expired, changed, unauthorized, unsupported or unfunded requests without dispatch.
3. Capture that reservation once only after verified output is durably committed. Release on definitive nonbillable failure. Reconcile unknown provider outcomes before capture, release, or a replacement dispatch; timeouts do not prove that no work occurred.
4. Deduplicate submission, worker execution, callbacks, and settlement. Explicit retry is visible and follows the ratified quote/reservation rules; it cannot silently duplicate charges.

Generation remains disabled until Billing ratifies the charging lifecycle and required contracts exist. Replace “Charged when you save or schedule” and the slideshow copy equating cost to saving with copy matching the ratified policy. Under the proposed policy, approval explains reservation before generation and charge after verified completion. Saving a draft/caption and scheduling an existing variant do not create another generation charge. A requested regeneration is a separate approved operation. Persona base-image generation and training are separately priced and approved; uploading/selecting a base image does not imply approval of paid training. Fixture values such as 4/984/965 credits are not authoritative prices.

## Durable behavior and access invariants

All reads, mutations, nested references, job operations, media previews, and downloads require current Identity actor/workspace membership and appropriate role. A browser-selected workspace never grants authority. Cross-workspace identifiers must not resolve or be attached through parents, sets, personas, jobs, or quote inputs. Private media access must be bounded and revocable through the shared authorization contract.

Jobs survive process restarts and expose truthful queued, running, verified-success, failed, canceled, or unknown/reconciling outcomes. Provider acceptance alone is not success. Cancellation and late provider results must reconcile deterministically with settlement; do not promise cancellation or refunds before an outcome is known. Missing credentials, unsupported capability, invalid inputs, denied access, no entitlement, insufficient credits, quota exceeded, version conflict, and real provider failure have distinct actionable states. Preserve saved drafts after recoverable failure. Do not fabricate generation, research metrics, training, publication, or provider responses.

## Acceptance evidence

| Acceptance area | Required evidence |
|---|---|
| Persistence and UI integration | Save/reload each draft family, caption/script edit, feedback, persona and ordered set; switch workspace; restart job execution; demonstrate actual existing UI actions reach persistent state. |
| Input and source integrity | Exercise each form family and missing prerequisite; reject unknown formats/modes; prove source/set changes invalidate quotes and revoked or cross-workspace references prevent submission. |
| Upload and output verification | Test exact supported types and size boundaries, spoofed/undecodable content, context-specific image-only/video-only rejection, incomplete upload cleanup, concurrent quota contention, and authorization on real preview/download. |
| Generation and billing lifecycle | Approved input reaches a configured adapter; output is verified and durable before Ready/capture; duplicate requests, callbacks and workers produce one operation/settlement; test failure, timeout, cancellation/late-result and reconciliation races. |
| Authorization and revision safety | Prove workspace isolation on every resource family and nested reference, current membership enforcement, unauthorized media rejection, stale caption conflicts, immutable variants and dependency-safe archival. |
| Persona flow | Resume draft, validate each source, independently approve paid stages, inspect base image, observe real training completion or explicit unavailable/failed state. |

Provider test doubles may establish boundary behavior but cannot establish live generation/training acceptance. Missing real provider credentials, object storage, durable workers, ratified Billing/Identity contracts, approved frontend ownership, or an isolated test database must be disclosed as blockers; do not call affected journeys complete. Verification must not migrate production, deploy, publish content, purchase anything, or spend on advertising.

## Contracts and decisions required before implementation

- Identity: shared authenticated actor/workspace resolution, role checks, server DB and transaction access, errors/validation, workspace client context/fetch, migration integration convention.
- Billing: authoritative capabilities, entitlements/storage quotas, expiring input-bound quotes and idempotent reserve/capture/release/reconciliation; ratification or explicit replacement of the proposed settlement policy and corresponding UI copy.
- Brand: authorized versioned brand/product/demo/source-asset references.
- Intelligence: stable inspiration/source IDs and versions, provenance, permissions/access terms and availability/revocation checks.
- Planning: immutable brief versions, Relay request/progress references and approvals routed through Creative/Billing invariants.
- Publishing/Advertising: immutable verified variant/media references, placement summaries and archive dependency checks; placements never require copying or regenerating the underlying creative.
- Coordinator: configured provider choices, storage and durable worker ownership, assigned shared frontend edits (including source/set selection and persona completion), isolated testing setup, and explicit GO after all planning review gates.

## Root Brand media scope correction

Decision provenance: subsequent explicit root instruction corrects the generic-only upload scope. Inspected baseline `brand.tsx` at source commit above: pronunciation uses `audio/*`; Brand demo advertises “MP4 or MOV · Max 100MB · Max 30s”. The current working source has changed during implementation; its interim 50 MiB/10-minute demo copy is not the accepted requirement. Root fixes binary limits at `pronunciation_audio` 10 MiB/60s and `demo_video` 100 MiB/30s, inclusive. Generic library video remains 50 MiB.

Brand attaches an exact immutable ready pronunciation-media ID/version through Creative’s public server port, with workspace authorization, context/type/version verification and private access; it cannot attach staging/failed/foreign/stale versions or arbitrary URLs. The existing `audio/*` selector is convenience only: accept only server-supported actual audio MIME/container/codec combinations with verified audio stream and duration; reject malformed, disguised, video-containing or unsupported content. This does not grant Creative edits to Brand’s pronunciation UI outside its MediaUpload assignment; coordinate that UI with Brand. Acceptance adds malformed audio, MIME/container mismatch, exact size/duration boundaries, overduration, wrong context, foreign/stale/not-ready version attachment and private playback authorization.
