# Brand final independent UI review

## Current status — final reviewed UI source PASS

**FINAL CURRENT GATE: PASS for the authorized Brand UI source, including B8 product photo ordering.** All five findings below are resolved in the final re-reviewed snapshot (`brand-client.tsx` SHA-256 `07913b5a2e8a6922b4ee5c4f777f94f1a064cc02db6b7ded7c8a193b05d8316d`). Independent reviewer `/root/final_ui_review`, original explicit dispatch `gpt-6.1-sol`, reasoning `medium`. Eleven component/browser harness scenarios passed independently. Real Creative binding and provider end-to-end acceptance remain pending; this is not full-domain completion. See the final disposition at the end for precise scope and evidence.

## Historical review record

Earlier gates and hashes below describe earlier snapshots and are preserved as history; they are superseded by the current gate above and final disposition below.

Gate: **CHANGES REQUIRED** for the reviewed snapshot. Reviewer `/root/final_ui_review`, explicitly dispatched `gpt-6.1-sol`, reasoning `medium`, independently of the implementation author. No implementation edits made. Reviewed working tree on HEAD `2c2942778dc8677e46ba41c8462d51193f33e45d`; source paused by coordinator. This gate is UI source/integration review, not full-domain acceptance.

Inputs: reviewed Brand PRD, technical specification, implementation plan, previous `ui-code-review.md` including dispositions, shared contracts, `apps/web/AGENTS.md`, materialized Identity e835c14 reference provider/request/auth/schema contracts, current Brand routes and production composition. Identity foundation files are upstream reference dependencies and must be excluded from the Brand commit.

## Findings

1. **P2 — Refresh application compares unrelated completion counters and leaves the UI busy.** `brand-client.tsx:658–705`: apply captures `selectionInstanceRef` but catch/finally use `isRefreshCurrent`, which compares `refreshInstanceRef`. `stopRefreshPolling()` increments the refresh counter immediately before this. In the ordinary first refresh → select one → apply journey, selection is 1 and refresh is 2; successful application displays the applied result but never clears `refreshBusyKey`. The refresh button remains disabled and says Starting refresh. On failure, the same mismatch suppresses the refresh-specific error and prevents retry/dismiss. Compare the same operation token throughout, and test enabled controls after both successful and failed application. Independent browser probe reproduced disabled refresh after successful apply.

2. **P2 — Stop checking permanently retains the start operation's busy flag.** `brand-client.tsx:520–525, 637–646`: start holds `refreshBusyKey` across polling. Stop checking increments its completion generation, so the start finally rejects its now-stale token and cannot clear that flag. Check status may subsequently finish but only clears polling state. The user cannot start another refresh after stopping. Cancel the polling generation while explicitly retiring its busy ownership, without allowing an obsolete operation to clear a later one. Add a stop → resume/finish → new refresh regression. Source-confirmed distinct trigger from finding 1.

3. **P2 — Product conflict recovery requires discarding the retained draft.** The product modal renders `formError` without an in-dialog reload/rebase action; the only Reload current version action is outside the dialog. Shared Modal traps keyboard focus and its backdrop covers the page. Closing invokes `closeProductForm`, clearing name, description, price, selected files and ready upload metadata. A stale-revision product submission therefore cannot deliberately rebase its retained draft. Put the reload action inside the modal while preserving all draft/upload state; subsequent retry must use a fresh intent. Independent browser probe advanced the adapter's server revision, submitted the draft, and observed one page reload button but zero inside the open dialog. This is the product equivalent of the previously resolved profile-modal finding.

4. **P2 — Production UTC fallback is represented as a workspace timezone.** `presentation/runtime.ts:82,88` unconditionally supplies `timezone: "UTC"`; current Identity WorkspaceContext supplies no workspace timezone. `BrandService.readContext` interprets any supplied timezone as `timezoneSource: "workspace"`, so the new UI renders UTC without the promised fallback qualification. UI correctly honors the DTO, but the actual bound composition fabricates its source. Omit the timezone when unavailable (or bind a real agreed workspace timezone) so the existing fallback label is truthful. Do not claim configured workspace-timezone acceptance from a deterministic context adapter.

## Agreements and limits

- Profile/rule/promotion/product and pronunciation command DTOs agree with actual routes, including `{profile,result,replayed}` acknowledgements. Refresh uses the actual POST enqueue, GET status, POST selected IDs with jobRevision, and DELETE dismiss routes. Safe HTTP(S) source links and retrieval dates are rendered; suggestions require explicit selection and only the backend-supported name/whatYouDo fields are accepted. Poll loop is bounded at 25 GETs, with abort-aware intervals; no server-job cancellation is claimed by Stop checking.
- Complete original commands and idempotency UUIDs survive ambiguous mutation retries; successful receipts retire attempts, deliberate rebase clears them. Revision ordering guards and workspace/draft-instance checks retain the previous fixes. Backend independently checks stale profile/website/job state; a test adapter is not authorization or transaction evidence.
- Promotion status uses matching-revision server context; unavailable context is labeled unavailable. Proof copy does not claim independent verification. Profile fixtures and fabricated pronunciation/logo claims are removed in assigned regions.
- Optional BrandMediaUploadPort passes real File objects to a Creative-owned injected uploader and submits only ready asset metadata. Product failure retains selected files and ready metadata; workspace/form cancellation aborts uploads and fences late completions. The production Brand composition still supplies no Creative ready-association port, and the application currently injects no real browser upload port. Conditional unavailable messaging is appropriate; this is **not** real product-photo/audio acceptance. B8 ordering/main controls and B9/B10 general media acceptance remain blocked; do not waive these because a deterministic upload port passes.
- Exact text comparison against HEAD confirms **Competitors and MediaUpload function bodies unchanged**. Their fixture/browser-storage behavior remains outside the grant and does not prove B9/B10.
- Shared Identity provider/request helpers are present as pinned references and signatures match the wrappers. This review does not attest Clerk sessions, live DB persistence, configured workers, Creative bytes/private previews, or cross-session integration.

## Verification

Ran `/workspace/scratch/5f6d83cf0414/brand-ui-harness/node qa.mjs` (command: `node qa.mjs` in that directory): all six scenarios passed, with no browser page errors. It bundles actual Brand components/shared Modal but substitutes InfoRow/Next Link presentation seams, a deterministic request adapter, and an artificial upload port. Covered profile cancel/save, sourced selective refresh application, product failure/retry, upload failure/ready metadata, late other-workspace rejection and canceled/reopened product form rejection. These do not run actual HTTP routes or Identity provider. The original refresh scenario checks application only, omitting busy cleanup, which is why it passes despite finding 1.

Additional temporary `qa-review.mjs` probe, with the same actual components and adapter, reproduced post-apply refresh disabled and inaccessible product conflict reload. No production source changed. Stop-checking cleanup and timezone source are source-confirmed; no live provider claim. Required new regression coverage should exercise apply success/failure cleanup and polling cancellation, plus retained product conflict rebase.

## Reviewed SHA-256 snapshot

| File | SHA-256 |
|---|---|
| client/brand-client.tsx | `f9076e89f50b4941617bf858d6f6d4d2e861738ae1df533ea235d15a04fa5e7b` |
| client/brand-workspace.tsx | `ba43ed789291897deeb8ac9c97aa7d382d64755a8590b64d92054b10bed48265` |
| client/media-upload-port.ts | `6b4d4acba38ca071bd75da6d0629635f837d7435fa13d4095a4ba93e1dbcfbc2` |
| client/mutation-request.ts | `8d4a7ceb431e75cc905f7e09e19b64b13d6071873bda8ac5d95c6b4a47075f3d` |
| client/mutation-request.test.ts | `0c8276716e3d7bd89e2231f0220fb4c1651f8aa76a75071cdcd45d0875a877eb` |
| components/fastlane/brand.tsx | `54ca6e3652ea0475e39a9b5d1ebdd7dec917f608879bbc67626f317c77904735` |
| presentation/runtime.ts | `a63b40fad699e2287ae31bc3766a794292515f101050764015dd8671b2ff507a` |
| app/api/brand/[workspaceId]/refresh/[jobId]/route.ts | `7dd5e937fb046b5de445cdcfde4a4ae84e0ae01aa90ecf3de4c89d82b7ed677e` |
| Identity reference lib/client/api-fetch.ts | `f3c1835244012024212ec282747d1da987efeb791ccdc7ec9f4ac62f83d100df` |
| Identity reference components/providers/workspace-provider.tsx | `1b91da884bdeca7a8ea283066196137186a19cc30dc77d9028c004e82b3a2190` |

Paths above are under `apps/web/src/modules/brand/` for client/presentation entries and `apps/web/src/` for remaining entries. Findings require fixes and independent re-review before this UI snapshot can pass.

## Independent re-review of fixes — 2026-10-25

**UI review gate: PASS within the reviewed scope.** Original independent reviewer `/root/final_ui_review`, explicitly dispatched `gpt-6.1-sol`, reasoning `medium`, rechecked the paused UI author's fixes and current production adapter. No model substitution and no implementation edits by reviewer. This supersedes the earlier CHANGES REQUIRED gate for the snapshot below; it does not grant full Brand/media/provider acceptance.

- **Finding 1 resolved.** `applySuggestions` catch and finally now use `isSelectionCurrent`, comparing the same workspace and selection-instance token captured for the command. Successful and failed applies release busy state; failure remains visible and retry/dismiss controls are enabled. Source plus browser regression verified.
- **Finding 2 resolved.** `stopRefreshPolling` invalidates and aborts the old polling generation, then explicitly clears polling and busy flags. The obsolete operation cannot subsequently clear a newer operation's state because its finalizers remain generation-guarded. Browser verified stop → check status → completion → another refresh, including enabled refresh controls after stopping.
- **Finding 3 resolved.** Product dialog now exposes its own Reload current version action for conflicts. It calls the existing rebase routine without closing or clearing product inputs, selected files or ready upload metadata. Rebase retires old command attempts, reloads saved state and permits a deliberately new command. Browser verified conflict with a ready photo, in-dialog reload, retained name/file/ready metadata and successful retry with the same ready asset metadata.
- **Finding 4 resolved against current production adapter source.** Both Identity adapter branches now omit unavailable timezone, so `BrandService.readContext` selects UTC with `timezoneSource: "utc-fallback"`; the UI displays the existing UTC fallback qualification. Actual configured workspace timezone remains outside this evidence because the current Identity contract does not provide one. This is source verification of truthful fallback, not a live timezone integration run.

Independently ran `node qa.mjs` in `/workspace/scratch/5f6d83cf0414/brand-ui-harness`: **all nine scenarios passed**, process exited 0 and page-error assertion passed. The previous six journeys remain green; added coverage checks successful/failed apply cleanup, stopped/resumed polling and retained product/photo conflict rebase. Harness still substitutes deterministic requests/upload readiness and presentation seams; it does not exercise actual HTTP routes, authorization, PostgreSQL, Clerk or Creative storage. Rechecked Competitors and MediaUpload function bodies: both remain exactly unchanged against HEAD.

Exact re-reviewed SHA-256:

| File | SHA-256 |
|---|---|
| apps/web/src/modules/brand/client/brand-client.tsx | `77519ce90e52cbf5ca19a99408a44ae0d9e04fd49e68f0b3c4b06e9df0c3e962` |
| apps/web/src/modules/brand/client/brand-workspace.tsx | `ba43ed789291897deeb8ac9c97aa7d382d64755a8590b64d92054b10bed48265` |
| apps/web/src/modules/brand/client/media-upload-port.ts | `6b4d4acba38ca071bd75da6d0629635f837d7435fa13d4095a4ba93e1dbcfbc2` |
| apps/web/src/modules/brand/client/mutation-request.ts | `8d4a7ceb431e75cc905f7e09e19b64b13d6071873bda8ac5d95c6b4a47075f3d` |
| apps/web/src/components/fastlane/brand.tsx | `54ca6e3652ea0475e39a9b5d1ebdd7dec917f608879bbc67626f317c77904735` |
| apps/web/src/modules/brand/presentation/runtime.ts | `ba817428e201e54eb53a90f205286a9a7b7adb880bbda30dda5ad2f692ac1e17` |
| Identity reference apps/web/src/lib/client/api-fetch.ts | `e772d36766642a479fd250559cf9dccb4f98fee8120a1446d2416d2bd7e0545b` |
| Identity reference apps/web/src/components/providers/workspace-provider.tsx | `4702b86249c8e1686f720bc136b442d193684d089a448f6297247e5ecb38e0a5` |
| scratch harness qa.mjs | `d0b1d0188887173910326a11f30830229ed50f4c7e67c5c31e49ac3800afd076` |
| scratch harness entry.tsx | `3cc609e9ae095550b71f58f4036b587e0a6bce75a6abbd50155b392ba8c46440` |

Identity references were updated locally to the coordinator's 2fe reference during this re-review; they remain upstream-owned, excluded from Brand's commit. The media-port and full-domain limitations above remain in force. New Creative integration or changes to the reviewed UI require their own verification; this review does not preapprove forthcoming injection, media limits or B8–B10 controls.

## B8 product photo manager independent review — 2026-10-25

**B8 UI source gate: CHANGES REQUIRED for finding 5 below.** Reviewer remains `/root/final_ui_review`, original explicit dispatch `gpt-6.1-sol`, reasoning `medium`, independently of the UI author. Reviewed paused source; no implementation edits. Prior findings 1–4 remain resolved; this is a newly authorized B8 control, not approval of real Creative integration.

**P2 finding 5 — Incomplete context page is presented as proof that no main image exists.** `brand-client.tsx:2000–2030` searches only `context.media` and renders No main image on file whenever no matching `isMain` item appears. Actual context route assigns only the first default 24-item `mediaService.list` page and separately exposes `mediaNextCursor`; client ignores that cursor for this claim. Media page order groups usage/product/ordinal, so a later product after the first 24 links, or a ready fallback after unavailable earlier photos, can have a real main image outside the returned page. The full scoped manager correctly loads it, contradicting the row. Treat absence on an incomplete context page as unknown (and direct users to Manage photos), or establish a complete product-specific result before claiming absence. Add a truncated-context regression. This is source-confirmed against the actual route/service; the harness always returns context media=[] and cursor=null and therefore cannot detect it.

The new manager otherwise agrees with the actual backend contracts:

- GET profile establishes the command revision; GET media scopes `usage=product_image`, productId, limit=24 and cursor. Client loads at most three pages/50 unique links, rejects invalid/mismatched/duplicate entries and incomplete oversize collections, then sorts by persisted ordinal. Server cursor revision checks reject page-to-page changes; any change after the profile read is safely rejected by command expectedRevision.
- PUT media/order sends usage, productId, the complete ordered linkIds and original expectedRevision, using the retained full-command/idempotency helper. Actual media repository returns `{revision,result,replayed}`, matching the client. No assumption of a profile-shaped receipt remains. Server checks collection completeness, uniqueness and active product ownership.
- Make first/Move up/Move down modify only the draft. Save failures retain its order and allow retry. Conflict action is available inside the dialog and explicitly explains that Reload current order replaces the order draft. Save acknowledges a committed receipt before notifying; refreshed reads supply authoritative availability/main selection. Private preview links render only for ready items with preview URLs; unavailable status is explicit.
- Manager load/save completions are fenced by workspace generation and manager instance; close/reopen/workspace change invalidates the instance and aborts loads. Old save rejection cannot write errors into a new workspace. Existing refresh busy cleanup and product conflict retention fixes remain present. Manage photos is disabled unless matching-revision context says mediaAvailable; it does not imply an upload port exists. Competitors and MediaUpload bodies remain exactly unchanged against HEAD.

Independently ran `node qa.mjs` in `/workspace/scratch/5f6d83cf0414/brand-ui-harness`: **11 scenarios passed**, process 0, page-error assertion passed. New cases verify 26 photos across two pages, failure-retained order, successful full 26-ID request, and late previous-workspace order rejection. Existing nine cases also pass. These are actual component interactions with deterministic requests/readiness; actual HTTP authorization, persistence, revocation and private Creative bytes remain unverified. The previously stated missing production Creative binding and B9/B10 limitations remain; no provider end-to-end acceptance is claimed.

Reviewed SHA-256:

| File | SHA-256 |
|---|---|
| apps/web/src/modules/brand/client/brand-client.tsx | `13df8b3ce08b8c7037d5903fddff01566f28ada8c56f036ce0970a3d769bbefd` |
| apps/web/src/modules/brand/client/mutation-request.ts | `8d4a7ceb431e75cc905f7e09e19b64b13d6071873bda8ac5d95c6b4a47075f3d` |
| apps/web/src/components/fastlane/brand.tsx | `54ca6e3652ea0475e39a9b5d1ebdd7dec917f608879bbc67626f317c77904735` |
| apps/web/src/app/api/brand/[workspaceId]/media/route.ts | `55b47d4cd04906198f6d3ede4ac9fbdfdcb6cf2e454753d5495c63de5eb2793a` |
| apps/web/src/app/api/brand/[workspaceId]/media/order/route.ts | `eae5645f488dd0ae5fd63ffec70b2d5ee9548153ede57ad749acd51c0cad1131` |
| apps/web/src/app/api/brand/[workspaceId]/context/route.ts | `74592433a0a4ecdd04bc58bc56017abb94acc13c1152a774395d02273c643407` |
| apps/web/src/modules/brand/application/brand-media-service.ts | `ddc7bde0ad467471de6fe3599dcd6ada1aef6f46131ff8b087f970e4dfb3d7b2` |
| scratch harness qa.mjs | `1c412a5231fdd16e52710430c1293d564846d5bad8cb9778a5e3ec40fcd64f63` |
| scratch harness entry.tsx | `fce91d01293c78bcb0d3b97588878c2baf33267d8ab9241063341ce92c87a524` |


## Final B8 surgical re-review — 2026-10-25

**Finding 5 resolved; FINAL CURRENT UI SOURCE GATE: PASS.** Same independent reviewer `/root/final_ui_review`, original dispatch `gpt-6.1-sol`, reasoning `medium`; no model substitution or implementation edits. Inspected the frozen surgical change: when no matching main image appears in an incomplete context page (`mediaNextCursor` present), the product row now explicitly says the summary may not include the main photo and directs the user to Manage photos. Only a complete available context page can produce No main image on file. The complete scoped manager remains responsible for discovering authoritative per-product main/availability state.

Independently reran `node qa.mjs` in `/workspace/scratch/5f6d83cf0414/brand-ui-harness`: **all 11 scenarios passed**, exit 0, browser page-error assertion passed. The B8 case now models 26 photos with the current main on page two: it asserts truthful incomplete-summary wording, absence of the false missing-image message and discovery of Current main photo on the manager's 26th item. Full-ID reorder, failure retention and workspace rejection cases remain green, alongside the nine prior scenarios.

Final re-reviewed hashes:

| File | SHA-256 |
|---|---|
| apps/web/src/modules/brand/client/brand-client.tsx | `07913b5a2e8a6922b4ee5c4f777f94f1a064cc02db6b7ded7c8a193b05d8316d` |
| scratch harness qa.mjs | `35f160284bc3a0057d909646c331a52191a29100bfa6520332fe7a0263da6dfe` |
| scratch harness entry.tsx | `3ee3f4d15c6c3d38c2aac03e69f3412460a55b779229775ced8a567055916631` |

This surgical re-review introduces no new source finding. Previous dispositions and unchanged ownership boundaries remain applicable. Harness transport/readiness are deterministic substitutes; this result does not attest live Creative upload/private bytes/revocation, Clerk sessions, real HTTP authorization or PostgreSQL. Coordinator-reported backend review is separate evidence and is not represented as work performed by this UI reviewer. Actual Creative binding and full provider acceptance still require verification.
