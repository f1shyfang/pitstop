# Instagram public evidence and TikTok Inbox accounting

Research date: 2026-11-16. Documentation and local-authority inspection only; no provider/account calls, production code, schema or policy activation. The sibling `instagram-public-evidence-and-inbox-sources-20261116.json` records primary URLs, access limitations, short excerpts and exact local input hashes.

## User decision recorded 2026-11-16

The user selected **“Keep Inbox gated until its accounting rule is defined (Recommended).”** This choice is settled. Default Inbox preview/readiness, new confirmation/admission and content dispatch must remain unavailable while that rule is undefined, with no conversion to Direct and no new post hold or provider content request. The original 50-unit/public-only settlement policy is unchanged. The remaining accounting-rule definition below explains the chosen gate; it is not an unanswered permission question. Instagram was not deferred by this answer.

## Instagram: established protocol and remaining audience proof

Keep the existing **Facebook Login, Page-linked professional-account** product and `graph.facebook.com` host. The [official overview](https://developers.facebook.com/documentation/instagram-platform/overview) distinguishes this from Instagram Login and Unified Login. Actual Page tasks, applicable permissions, token type and access level remain prerequisites; a newer recommended product is not authority to switch the integration.

The [publishing guide](https://developers.facebook.com/documentation/instagram-platform/content-publishing) and [container reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container) support one original create container, readiness polling, one publish of that exact container, and subsequent `PUBLISHED` container evidence. `FINISHED` establishes readiness only. Required AI disclosure can use `is_ai_generated=true` on container creation under Facebook Login; do not add trial, collaborator or partnership behavior to the reviewed payload.

Bind the returned **media ID** independently from the container ID. An authenticated [IG Media read](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media) can verify exact `id`, original `owner.id`, `media_type=VIDEO`, `media_product_type=REELS`, applicable AI label, and the provider-returned permalink. Its owner field is conditional on creator authority, so missing owner is unavailable evidence. Neither a permalink nor a field-access annotation named Public proves the media's audience. The [official SDK fields](https://raw.githubusercontent.com/facebook/facebook-python-business-sdk/main/facebook_business/adobjects/igmedia.py) corroborate these names but do not define a public-audience predicate. A user-level `is_published` field is not a documented per-media audience proof.

### oEmbed is not an accounting verifier

The current [Instagram oEmbed guide](https://developers.facebook.com/documentation/instagram-platform/oembed) supports Reels and excludes private, inactive, age-restricted and embeds-disabled accounts. The input may be the exact API-returned `/reel/{shortcode}/` permalink; there is no reason to fabricate or accept a client-supplied locator. A positive response provides embed HTML, not an authenticated media ID/owner receipt. Its documented use restriction prohibits deriving or persisting its data for purposes beyond front-end display. **Using that response or a derived publicness flag as durable Billing settlement evidence is therefore not a supported implementation contract.** Failure also cannot establish private visibility: disabled embeds and operational failures are alternative causes.

The current [official Graph oEmbed notice](https://developers.facebook.com/docs/graph-api/reference/oembed-post) says tokenless access began on 2026-06-15, including Instagram; ordinary embedding no longer requires App Review, with 1,000 requests per endpoint/hour. Existing approved Meta oEmbed Read token access retains a larger documented allowance. Do not restore the obsolete blanket requirement for an app token/feature. The readable examples describe v27.0; they do not silently upgrade this application's selected version or authorize accounting use. Deprecated author/thumbnail fields are not identity proof.

### Hashtag candidate: not yet an implementable Reels contract

[Hashtag Search](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/hashtag-search) explicitly discovers public media, requires actual Instagram Public Content Access App Review plus `instagram_basic`, and limits queries to 30 distinct hashtags in seven days. An exact **already-known original media ID** would correlate public evidence; a timestamp, caption match or newly guessed ID would not. Only an existing approved caption hashtag could be used; silent insertion is unauthorized.

However, the readable guide does **not explicitly establish that `recent_media` returns Reels**. Generic video support is insufficient. The [exact edge reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-hashtag/recent-media) was throttled; official SDK types do not resolve the semantic question. No conditional implementable Reels verifier is claimed.

| Required fact | Current evidence/disposition |
| --- | --- |
| Operator feature and actual grant | Public Content Access approval and `instagram_basic` are documented prerequisites; this app's approved use/feature was not inspected. |
| Caption scope | An already-approved hashtag is required for this candidate; captions without one remain uncovered. |
| Rate budget | The 30-hashtag/seven-day quota applies. [Platform rate limits](https://developers.facebook.com/docs/graph-api/overview/rate-limiting/) apply to Hashtag Search; do not borrow the general Instagram impressions formula. Actual app/user quota headers must be honored. |
| Reels support, page bounds, indexing/window | Exact current edge/version semantics and limits were not retrieved. No page count, indexed-by deadline or eventual-inclusion guarantee is invented. Any future implementation needs finite local request/page/time caps; absence or exhaustion stays unknown. |
| Positive correlation | Must match the exact original API-returned ID after original owner/product/label verification, under a supported, permitted public-only surface. No match never proves private or never-public. |

[Business Discovery](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/business-discovery) describes published objects and public *fields*; that wording alone is not accepted as per-media public audience proof.

The general unknown remains a documented, permitted **per-original-media public-audience predicate** for this Facebook Login path/version and retained captions/account states. The correct [professional-account Help page](https://help.instagram.com/138925576505882), covering the Business-versus-Creator question, returned a login gate; its alternate route was throttled, and its Facebook alias redirected to login. No current official universal professional-account/public invariant was independently retrieved, and secondary assertions are not accepted as a substitute. Implementation can preserve real create/published/unknown evidence and the original hold, but public-only capture needs the missing predicate. Instagram remains included unfinished work, not a newly deferred mode.

## Inbox: policy authority and bounded accounting matrix

Local scope remains `backlog.json`'s 112 obligations and the manifest's retained Publishing-P06/P07 handoff, public result and recovery leaves. Commercial payments, supplier purchasing/funding, advanced Identity/invitations and LinkedIn outbound remain deferred. This research changes none of those dispositions.

`mvp-pilot-policy-plan-20261029.md` lines 66, 111, 135 and 260, together with the implemented `PILOT_POLICY`, establish the same finite **50 lifetime published-post units**, original reservation identity, genuine supplied-AppTx terminal verifier and monotonic settlement. The current session steering recorded in `publishing-next-modes-primary-contracts.md` preserves original-hold/public-only settlement. The older full-plan `tech-spec.md` suggestion of billable inbox-handoff capture is conditional on a Billing contract and is not that pilot contract.

| Actual original evidence | Existing authorized disposition |
| --- | --- |
| Verified cancellation before any dispatch, or genuine original initialization nonsubmission | Release only the original unused unit through its actual terminal proof. |
| Initialization, transfer, processing or `SEND_TO_USER_INBOX` | Persist the distinct stage; keep the original hold. Handoff is not public delivery or a refund. |
| `PUBLISH_COMPLETE` without public IDs, private completion, expired credentials or observation budget | Preserve evidence/attention and original hold. None proves never-public delivery. |
| Authenticated public IDs tied to the exact original publish ID | Append every distinct lossless ID and public evidence; exact replay adds no unit/effect. Do not erase public history after later nonpublic visibility. |
| Multiple public IDs or an additional later ID | Preserve all IDs and original reservation/accounting state; surface cardinality attention. No replacement hold, extra debit, quota reset or fabricated single-post finality. |

TikTok's [status contract](https://developers.tiktok.com/docs/en/content-posting-api-reference-get-video-status) explicitly permits multiple posts from one uploaded draft. Public IDs appear only after public moderation; inbox completion and public delivery remain distinct. Its [Upload contract](https://developers.tiktok.com/docs/en/content-posting-api-reference-upload-video) requires the actual `video.upload` grant and original `publish_id`; the creator completes editing/posting. An observed singleton does not establish that the original draft cannot yield more IDs later.

**Remaining local contract gap:** the ratified one-unit original hold does not define an Inbox unit/finality rule for that provider-supported one-to-many outcome. There is no located authority to charge handoff, treat arbitrary many public posts as one, reserve a guessed maximum, debit unreserved later IDs, or reuse Direct's exceptional multi-ID matrix as normal Inbox accounting. Record public facts truthfully while accounting is unresolved; do not label a captured unit as held. This identifies the exact included implementation decision still missing, rather than inventing commercial policy or requesting a new user approval flow.

Before new default Inbox confirmation, the same policy/factory must have a closed original-unit matrix covering zero, one, multiple and later IDs; initial/late evidence; actual owner/grant loss; idempotent settlement and original 50th/51st races. Bounded original-ID polling, handoff UI/history, cancellation and recovery plumbing can proceed without inventing that accounting rule or claiming default readiness.
