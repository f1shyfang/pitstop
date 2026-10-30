# Creative feature coverage checklist

Inventory at product commit `61486fb99e470f2a72a39458cdc6be040989d7d4`; recovery evidence at `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`. This is coverage accounting, not an implementation checklist marked complete. `Covered` means explicitly included in this planning scope. Every enabled format requires AC02–06, AC10–15 plus the row-specific composition test; missing renderer/provider/rights means reasoned unavailable, not generic-video fallback.

## All 46 format entries

E2 is `data.ts` raw entry, E3 `Builder`/`Catalog`; current published behavior for every row is a catalog card and shared disabled builder, not live generation. Recovery `format-input.ts` validates a shell only; CR-35 and runtime disabled capabilities prevent blanket format readiness. Wall of Text is planned as a static image, correcting recovery's generic-video assumption. Slideshow remains an ordered image carousel, not a video just because recovery currently maps it that way. Query routes are two catalog identities (`ai:image`, `ai:video`), never a duplicated AI capability entry.

| ID / coverage | Exact entry | Route slug | Required sources | Output / composition acceptance |
| --- | --- | --- | --- | --- |
| F01 Covered | Slideshow | `slideshow` | ordered images/set + slide text | ordered image carousel, editable text; blank/remix; no new pictures by default. Test the named composition, or show specific unavailable reason. |
| F02 Covered | Wall of Text | `wall-of-text` | script/idea; optional allowed persona | legible text on plain background; static image output. Test the named composition, or show specific unavailable reason. |
| F03 Covered | Cutting Fruit | `cutting-fruit` | script/idea; optional allowed persona | Your text over a generated kitchen clip. Test the named composition, or show specific unavailable reason. |
| F04 Covered | On a Walk | `on-a-walk` | script/idea; optional allowed persona | Your text over a generated walking selfie. Test the named composition, or show specific unavailable reason. |
| F05 Covered | Netflix Documentary | `netflix-documentary` | script/idea; optional allowed persona | Your text over a generated interview clip. Test the named composition, or show specific unavailable reason. |
| F06 Covered | Talking Head UGC | `talking-head-ugc` | script/idea; optional allowed persona | AI avatar speaks a script to camera. Test the named composition, or show specific unavailable reason. |
| F07 Covered | UGC + Reaction | `ugc-reaction` | script/idea; optional allowed persona | claim clip + reaction/answer timing. Test the named composition, or show specific unavailable reason. |
| F08 Covered | Product Spokesperson | `product-spokesperson` | product image | A character holds your product and talks about it. Test the named composition, or show specific unavailable reason. |
| F09 Covered | Unboxing | `unboxing` | product image | A creator opens the box and talks through the reveal. Test the named composition, or show specific unavailable reason. |
| F10 Covered | Street Interview | `street-interview` | script/idea; optional allowed persona | Impromptu street vox-pop that looks like unedited iPhone footage. Test the named composition, or show specific unavailable reason. |
| F11 Covered | Notes Green Screen | `notes-green-screen` | script/idea; optional allowed persona | A presenter with a mic talks over an iOS Notes list. Test the named composition, or show specific unavailable reason. |
| F12 Covered | Speaking Hook & Demo | `speaking-hook` | demo video | Someone says the hook out loud, then your demo. Test the named composition, or show specific unavailable reason. |
| F13 Covered | Talking Head Green Screen | `talking-head-green-screen` | demo video | AI avatar composited into the corner of a demo video. Test the named composition, or show specific unavailable reason. |
| F14 Covered | Green Screen Mobile with App | `green-screen-mobile-app` | approved app screenshot/product reference | A presenter holding a phone with your app on screen. Test the named composition, or show specific unavailable reason. |
| F15 Covered | AI News Anchor | `news-anchor` | script/idea; optional allowed persona | A news anchor breaks your customer's problem as tonight's top story. Test the named composition, or show specific unavailable reason. |
| F16 Covered | Ted Talk | `ted-talk` | script/idea; optional allowed persona | An expert on a conference stage delivering one idea to a room. Test the named composition, or show specific unavailable reason. |
| F17 Covered | Podcast | `podcast` | script/idea; optional allowed persona | two distinct hosts, dialogue timing and captions. Test the named composition, or show specific unavailable reason. |
| F18 Covered | Baby Podcast | `baby-podcast` | script/idea; optional allowed persona | two distinct baby characters, dialogue and captions. Test the named composition, or show specific unavailable reason. |
| F19 Covered | Replying to Comment | `comment-reply` | script/idea; optional allowed persona | viewer comment text and authorized sticker template. Test the named composition, or show specific unavailable reason. |
| F20 Covered | Ask Me a Question | `ask-me-a-question` | script/idea; optional allowed persona | follower question text and authorized question sticker. Test the named composition, or show specific unavailable reason. |
| F21 Covered | Casual Car Ride | `casual-car-ride` | script/idea; optional allowed persona | two driving call participants with coherent dialogue. Test the named composition, or show specific unavailable reason. |
| F22 Covered | Yapper | `yapper` | script/idea; optional allowed persona | Someone chatting to their front camera like a call with a friend about the problem your product fixed. Test the named composition, or show specific unavailable reason. |
| F23 Covered | Beginner, Intermediate, Expert | `three-takes` | script/idea; optional allowed persona | three distinct speakers and escalating takes. Test the named composition, or show specific unavailable reason. |
| F24 Covered | Two People in the Car | `two-people-car` | script/idea; optional allowed persona | driver/passenger split-screen roles. Test the named composition, or show specific unavailable reason. |
| F25 Covered | Whiteboard Presenter | `whiteboard-explainer` | script/idea; optional allowed persona | A person at a hand-drawn whiteboard explains your idea to camera. Test the named composition, or show specific unavailable reason. |
| F26 Covered | Claymation | `claymation` | script/idea; optional allowed persona | Stop-motion clay ad with narration and captions. Test the named composition, or show specific unavailable reason. |
| F27 Covered | Lego | `lego` | script/idea; optional allowed persona | Stop-motion Lego brick ad with narration and captions. Test the named composition, or show specific unavailable reason. |
| F28 Covered | Barbie | `barbie` | script/idea; optional allowed persona | Stop-motion fashion-doll ad with narration and captions. Test the named composition, or show specific unavailable reason. |
| F29 Covered | Felt | `felt` | script/idea; optional allowed persona | Stop-motion felt ad with narration and captions. Test the named composition, or show specific unavailable reason. |
| F30 Covered | Talking Objects | `talking-objects` | script/idea; optional allowed persona | A niche object talks straight at the viewer to drive the point home. Test the named composition, or show specific unavailable reason. |
| F31 Covered | Talking Animals | `talking-animals` | script/idea; optional allowed persona | An animal living an ordinary human day talks straight to camera. Test the named composition, or show specific unavailable reason. |
| F32 Covered | Talking Puppet | `talking-puppet` | script/idea; optional allowed persona | A marionette puppet talks to camera while it gets on with its day. Test the named composition, or show specific unavailable reason. |
| F33 Covered | Skeleton | `skeleton` | script/idea; optional allowed persona | Educational skeleton video with narration and captions. Test the named composition, or show specific unavailable reason. |
| F34 Covered | Studio Ghibli | `studio-ghibli` | script/idea; optional allowed persona | Hand-painted anime short with a storyteller narrating. Test the named composition, or show specific unavailable reason. |
| F35 Covered | Zack D Films | `zack-d` | script/idea; optional allowed persona | Multi-cut Zack D Films-style 3D animation that explains an idea through a metaphor or story. Test the named composition, or show specific unavailable reason. |
| F36 Covered | Comic | `comic` | script/idea; optional allowed persona | Comic-book style video with narration and captions. Test the named composition, or show specific unavailable reason. |
| F37 Covered | Paper Cutout | `paper-cutout` | script/idea; optional allowed persona | Stop-motion paper cutout ad with narration and captions. Test the named composition, or show specific unavailable reason. |
| F38 Covered | Chalkboard | `chalkboard` | script/idea; optional allowed persona | A hand draws a chalk explainer in sync with a human voiceover. Test the named composition, or show specific unavailable reason. |
| F39 Covered | Singing Ad | `singing-ad` | script/idea; optional allowed persona | original lyric/music rights, sung synchronized audio. Test the named composition, or show specific unavailable reason. |
| F40 Covered | Pixar | `pixar` | script/idea; optional allowed persona | 3D animated feature-style ad with narration and captions. Test the named composition, or show specific unavailable reason. |
| F41 Covered | Pixar Green Screen | `pixar-green-screen` | script/idea; optional allowed persona | An animated expert in the corner explains while scenes change behind them. Test the named composition, or show specific unavailable reason. |
| F42 Covered | Video Hook & Demo | `video-hook-and-demo` | demo video | Hook clip + app demo stitched together. Test the named composition, or show specific unavailable reason. |
| F43 Covered | Character Swap | `character-swap` | source video | preserve source timing/background; authorized replacement character reference. Test the named composition, or show specific unavailable reason. |
| F44 Covered | Custom | `custom` | own ready image/video | no AI dispatch for unchanged upload; preserve image/video kind. Test the named composition, or show specific unavailable reason. |
| F45 Covered | Images | `ai?tab=images` | prompt; optional reference image | image-only controls; actual configured model; no video duration. Test the named composition, or show specific unavailable reason. |
| F46 Covered | Videos | `ai?tab=videos` | ready still + motion prompt | motion from still; video controls and image reference actually sent. Test the named composition, or show specific unavailable reason. |

The seven explicit E2 `needs` entries are F08, F09, F12, F13, F14, F42, F43. F01/F44/F46 have additional functional media prerequisites. Group counts: words-over-clip 5; person-on-camera 20; animated stories 16; footage 3; AI Studio 2. Catalog prices: first two 5; most generated videos 240 estimate; Speaking Hook 64; Green Screen Mobile 91; Whiteboard 255; Video Hook 5; Character Swap 15/second; Custom 5; Images from 2; Videos 48. These are historical fixture labels, never authoritative charges; unchanged Custom becomes no-AI-charge per AC04.

## Feature/subfeature inventory and gaps

| Checklist | Feature/subfeatures | Existing behavior / evidence | Recovery / dependency and planned criterion |
| --- | --- | --- | --- |
| C01 Covered | Studio tabs, overview prompt, shelf anchors, latest, competitor/trending/template previews and remix entry | E3 Studio/Trending; fixture counts and posts, E4 Composer | Intelligence provenance + Planning composer, real workspace latest; AC01–03 |
| C02 Covered | 46 cards, groups/search/ready-needs filters, prerequisite badge, cost basis, unknown routes and AI query tab | E2/E3, inspected E6 screenshot | Per-format capability/renderer registry; counts dynamic; AC02–03 |
| C03 Covered | blank/remix slideshow, trend chooser, slide navigation, ordered text/media editing, mention/steer | E3 Builder previews five fixture slides, no editable slide persistence | Persist ordered slides/sets and licensed source; AC03–05 |
| C04 Covered | non-slideshow script/prompt, reference upload, Flux/GPT Image/Seedream choices, ratio, duration, language and captions | E3 controls mostly uncontrolled/disabled; AI video still has image-oriented labels | R4 model mapping missing; actual models/capabilities and input mapping; AC03–05/10 |
| C05 Covered | quote/price/credits/ended-plan, explicit approval, retry/cancel/status/result/reload | E3 hardcoded 610 + ended plan | R4 durable jobs partially exist; Billing runtime unbound; AC05–06/13 |
| C06 Covered | media selection, drag/drop, multipart progress/finalize, decoded limits, private preview/download, cleanup/quota | E4 filenames only, E3 0/500MB | R4 real S3/probe partial, reserve+intent and cleanup gaps; AC07/08/13 |
| C07 Covered | private Library grid/filter/search/show more, result details, caption-only export vs real media | E3 localStorage posts; captured previews and local caption download | CR-34 hydration/DTO gaps; cursor reads, actual bytes, status vs placement; AC08/10/14 |
| C08 Covered | sets: slideshow/video/curated, create/name/upload/delete; rename/reorder/archive required | E3 names-only local sets | R4 ordered exact members/CAS; licensed curated source missing; AC08 |
| C09 Covered | PostDetail preview, caption save, feedback, Edit/Make changes, script revisions, generation variants, Delete/archive | E3 local caption and removal, feedback transient, edit notice | R4 scripts/annotations partly implemented; CR-25/34; AC04/08/10 |
| C10 Covered | Schedule/placement status, download, dependency retention, distribution approval | E3 notices and fixture Posted/Scheduled | Publishing/Advertising own effects; exact media and policy contracts; AC08/11/14 |
| C11 Covered | Influencer four-step flow, traits, base generate/upload/gallery, 4/984 estimates, review/train/reuse/archive | E3 advances only to plan notice; no actual training | R4 drafts/base review + separate transport/dataset code, unbound training lifecycle; AC09 |
| C12 Covered | caption styles Classic/Outline/Yellow Pop/Headline/Off, seven text styles, caption text vs rendered captions | E5 PostChoices versus four Builder options | Planning owns settings, Creative freezes compatible values, CR revision preservation; AC10 |
| C13 Covered | all 16 languages; people/name/influencer defaults, deterministic Sometimes/Often, explicit overrides | E5 Language/PostChoices local keys; R4 validator only en/es/fr/de | Identity owns language, Planning owns choices; never silently coerce; AC10 |
| C14 Covered | AI/ad label preferences, mandatory facts, policy revision, unknown policy | E5 PostLabels; R1 latest policy contracts | Planning settings; Publishing/Advertising enforcement; Creative snapshots; AC11/14 |
| C15 Covered | Brand product photos/demo/audio references, pronunciation confirmation/purpose associations | E5 Brand MediaUpload; R3 audio/demo amendments | Brand Kit separate; preserve video-only past_ad pending decision; AC07/14 |
| C16 Covered | tenant access, current membership, service revocation recovery, stale UI, errors, audit, observability, testing/accessibility | E1 replica constraint; R1/R2/R4 | Adopt real Identity/AppTx and Billing; CR-01–36 must reconcile individually in future; AC12/13/15 |
| C17 Boundary | LinkedIn Outbound Generator | No entry in E2 | Separately owned planning; no outbound/send scope. Only future authorized asset contract; AC14 |

## Recovery reconciliation register

Do not cherry-pick implementation here. Future implementation must verify exact source and dispositions, including CR-01–36 in R3 (none waived by this plan), the actual schema/journal drift, native array/timestamp binding and route composition. Published partial modules are reuse candidates after review, not greenfield replacements.

1. Preserve/read both staging chains before adoption: binding latest `4c0b22e5b365d23e86daed5266c71c680d9f8f48`, distribution latest `0bba9fb9972d93a5ade01c2c9325bde00237b7e4`. The handoff/audit describe these as unreviewed; object contents were not independently inspected in this planning task. No behavior is credited from them.
2. Verify atomic supplied-AppTx Billing reservation + persisted returned operation ID; real terminal verifier after revocation; quota independent from generation credits; default runtime currently disabled. Separate missing internal bindings from external credentials.
3. Repair actual producer cleanup state projection, claim eligibility/lease/fence and one shared runner deadline; no network inside DB locks. Resolve committed-byte decommit contract rather than pretending release removes usage.
4. Verify output durable materialization, expected output types, script/style/persona/media input consumption and result projection; no broad format claim from transport alone.
5. Verify UI actual routes, typed DTOs, refresh/status/annotations and workspace generation fencing; current Library partial behavior remains unaccepted.
6. Root correction supersedes stale handoffs: canonical 0000–0011 unchanged, Billing owns 0012, Publishing owns 0013. Any new Creative migration needs a fresh allocation; this task changes no SQL/journal.
7. Historical tests do not establish current acceptance: root-relayed Creative native 4/4 covers narrow fixture corrections; prior combined suite 507 passed/1 failed/65 skipped; broad source not approved. No code/test/provider result is upgraded by these planning reviews.
