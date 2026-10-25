# Publishing provider implementation — preliminary independent review

Date: 2026-10-25 UTC. Reviewer routing: coordinator `/root` delegated this bounded review to `/root/publishing_provider_review`, explicitly requesting **GPT-6.1 Sol, medium reasoning** as independent reviewer. This report records that requested routing; it is not the Luna implementation author's self-review and is not the later full-domain gate.

Scope: provider checkpoint `46ed2e5`, actual `apps/web/src/modules/publishing/infrastructure/providers/{contracts,tiktok,instagram,youtube,linkedin}.ts`, `infrastructure/transport.ts`, provider tests, `domain/approval.ts`, and relevant approved PRD/technical specification requirements. The application/OAuth/jobs implementation was concurrently in progress and was deliberately excluded from overall-completion judgments. All line references below refer to the checkpoint content initially read, before concurrent fixes. No provider code or git state was changed by this reviewer. The only written repository file is this report.

**Preliminary result: changes required. This is not a full-domain implementation acceptance or release gate.** Missing live credentials/product approval prevents live verification; the code defects below require code fixes irrespective of credentials. Root's separate credential-availability finding is not duplicated here.

## Findings

### PROV-01 — P1: TikTok inbox initialization uses the wrong endpoint

Evidence: `providers/tiktok.ts:53–55` builds `video/inbox/` and thus `/v2/post/publish/video/inbox/init/`. The documented inbox path is `/v2/post/publish/inbox/video/init/`. Inbox handoff cannot initialize against the current path.

Fix: construct mode-specific exact paths; inbox request contains the inbox schema rather than unconditionally sending direct-post `post_info`. Assert the full URL/body/auth in a deterministic injected-fetch test for each mode. Source [S1].

### PROV-02 — P1: TikTok non-divisible sizes produce an invalid extra tail/count

Evidence: `providers/tiktok.ts:19–30` redistributes `floor(size/count)` then loops to exhaustion instead of merging all remaining bytes into the declared final chunk. For `15,000,001` bytes it produces `[5,000,000,5,000,000,5,000,000,1]`; init declares count 4, while `floor(video_size/chunk_size)` is 3. Many ordinary video lengths therefore violate TikTok's documented arithmetic and the approved spec §Upload algorithms.

Fix: nominal 5,000,000 bytes, N=floor(S/C), exactly N chunks for S>=C, with last chunk S-(N-1)*C. Preserve the valid below-5MB single-file case. Test non-divisible sizes (10,000,001 and 15,000,001), 9MiB, exact multiples, contiguity, count and final-tail bound. Source [S2].

### PROV-03 — P1: LinkedIn discards upload session token and rejects documented receipts

Evidence: `providers/linkedin.ts:10–24,87` discards `value.uploadToken`; `132–155` cannot supply it to finalize. `124–125,144` restrict ETags to 16–128 hex characters. LinkedIn documents uploadToken as the opaque init-to-finalize session binding and provides upload ETags such as `/ambry-videoei/signedId/...bin`, which this code rejects after a successful upload.

Fix: validate and retain bounded opaque uploadToken (empty string is valid in the official example), seal it with the session, and carry it unchanged into finalize. Treat bounded ETags as opaque receipts; reject controls/oversized values while supporting official signed-ID and hex formats. Keep order exact. Validate ranges form a contiguous complete partition in instruction order; current per-range checks at `75–86` permit gaps, overlaps and incomplete coverage. Test official-shaped receipts, nonempty/empty token carrythrough and invalid range partitions. Source [S3].

### PROV-04 — P1: YouTube upload phases omit required authorization and lack ambiguity probe

Evidence: `providers/youtube.ts:67–99` has no token input and sends upload PUT without Authorization. Official YouTube resumable protocol requires Bearer authorization on upload and resume PUTs. The file exports no empty PUT status query with `Content-Range: bytes */TOTAL`, needed to discover the committed byte boundary after interrupted/ambiguous upload; simply sending another chunk does not establish safe resume.

Fix: use credential capability/auth for every upload/probe; add a bounded known-session status query returning validated 308 range or final video identity. Persist/restore the existing session, never replace it merely after ambiguity. Test exact auth/header contracts for chunk and empty probe, partial acknowledgement, completion on probe and failed probe. Source [S4].

### PROV-05 — P1: Transport timeout and response byte cap do not cover body consumption

Evidence: `infrastructure/transport.ts:60–70` clears the AbortController timer immediately after fetch resolves headers. `76–84` then calls `response.text()` with no remaining timeout and only checks string length after the entire body has been buffered. A stalled streaming JSON response hangs the worker beyond its lease/budget; a huge response consumes arbitrary memory despite the advertised 512k cap. Character count also is not a byte cap.

Fix: keep the request deadline through body consumption, read through a byte-counted bounded stream, cancel the reader at the cap/deadline, and cancel unused error/redirect bodies. Make lifecycle ownership explicit so a caller cannot accidentally leave a raw response unbounded. Test with synthetic ReadableStreams that exceed the cap and that stall after headers; do not use real provider network.

### PROV-06 — P2: Upload acknowledgements permit malformed or impossible progress

Evidence: TikTok `providers/tiktok.ts:110–122` accepts any other 2xx via `assertSuccess`, permits 200 completion, does not enforce final/nonfinal 201/206 semantics, and verifies a reported range by substring. An expected end 9 accepts a range ending 99. YouTube `providers/youtube.ts:100–106` accepts `garbage-999999999`, a nonzero range start, an unsafe integer, or an end beyond file size as resume progress; malformed headers silently become offset 0.

Fix: strict provider-specific status and range parsing, safe integer/in-bounds checks, matching total and expected progression, exact contiguous `bytes=0-END` acknowledgement for YouTube. Distinguish a legitimately absent YouTube Range (zero received) from malformed content. Unrecognized responses preserve unknown rather than inventing progress. Add negative tests for substring collisions, unexpected 2xx, wrong total, malformed ranges and overshoot. Sources [S2,S4].

### PROV-07 — P2: Native transport errors can escape with sensitive URLs

Evidence: `infrastructure/transport.ts:60–70` has finally but no error normalization. A rejected fetcher, lower-level proxy/instrumented transport, or body reader can propagate raw Error text/cause containing the full signed session URL or token-bearing query parameters. TikTok upload URLs explicitly carry upload_token; LinkedIn and YouTube sessions are secrets. Fixed allowlists do not redact exception text. `assertSuccess` itself uses safe status-only text, which is good.

Fix: replace transport/body exceptions with a closed safe reason/category, without raw cause/message in returned errors, logs or audit data. Retain effect-boundary knowledge in orchestration so sanitized network errors after POST/PUT remain unknown. Test a fetcher/body stream that throws an error containing a sentinel secret and assert the sentinel never reaches outward error serialization.

### PROV-08 — P2: LinkedIn upload URL allowlist permits any subdomain and arbitrary ports

Evidence: `infrastructure/transport.ts:35–40` uses `hostname.endsWith('.linkedin.com')` in addition to exact origins. Consequently `https://anything.linkedin.com:8443/` passes, despite the documented fixed-origin boundary, and `linkedinUploadPart` sends the bearer token there (`providers/linkedin.ts:110–111`). Redirects and URL credentials are correctly rejected; there is no demonstrated arbitrary off-domain SSRF, but this is a broader network/credential trust boundary than specified.

Fix: use exact reviewed HTTPS origins for each protocol role; approve additional returned upload hosts explicitly when official evidence requires them, reject non-default ports, and avoid adding API Bearer credentials to signed media upload URLs when not required by the upload protocol. Test sibling/provider-looking suffixes, userinfo, custom ports and redirects without network. Source [S3] upload example uses signed URL and no Bearer header.

### PROV-09 — P2: Disclosure-capable provider initialization cannot represent approved disclosures

Evidence: TikTok `providers/tiktok.ts:44–60` accepts title/privacy only; YouTube `providers/youtube.ts:30–48` accepts title/description only. No disclosure input or explicit unsupported-disclosure rejection exists at these adapter boundaries. TikTok documents `is_aigc`, `brand_content_toggle`, `brand_organic_toggle`; YouTube documents `status.containsSyntheticMedia` and paid-product-placement details. Wiring a snapshot with mandatory labels into these APIs would silently omit them unless orchestration blocks before call. This is an adapter contract gap, not a claim that the unfinished workflow already sends mislabeled content.

Fix: feed effective approved supported fields through typed adapter inputs; explicitly reject required disclosures lacking verified support. Include disclosure fields in idempotent phase payload hashes and fixture assertions. Preserve fail-closed capability checks for Instagram/LinkedIn until supported field/policy evidence exists. Source [S5,S6].

### PROV-10 — P2: Public evidence and failure normalization need stronger identity/status binding

Evidence: `providers/instagram.ts:138–159` accepts any returned id with an Instagram permalink rather than requiring returned id == requested mediaId. `providers/youtube.ts:143–175` omits `status.uploadStatus` and maps every non-succeeded processing status, including documented failed/terminated, to processing indefinitely; it can label `{privacyStatus:'public',uploadStatus:'rejected',processingStatus:'succeeded'}` public because rejection was stripped. Unknown provider strings should not be interpreted as ordinary processing. TikTok `126–167` is only a pure mapper over caller-supplied strings/booleans, not an authenticated status adapter; a verified `/status/fetch/` adapter and error.code validation must exist before this mapper constitutes public/inbox evidence. It currently retains only one public ID, whereas the spec requires all returned public IDs.

Fix: bind response identifiers to the saved operation/media; parse normalized known processing/failed/unknown statuses, require successful upload/public evidence, add the real TikTok status read with success envelope and lossless string IDs/multiple-ID preservation. Keep missing/unknown data unknown. These gaps are independent of live credentials, and must be checked when the unfinished orchestration is integrated. Sources [S6,S7].

## Verification and positive observations

The existing network-injected provider test file was executed at approximately 17:09 UTC using `apps/web/node_modules/.bin/vitest run src/modules/publishing/infrastructure/providers/providers.test.ts` from apps/web. It reported **3 passed, 1 failed**: LinkedIn init fixture no longer matched its schema. A concurrent implementation edit apparently introduced required uploadToken while this test was running; this is a current working-tree observation, not an attributed failure in the pinned checkpoint. Do not use this report as evidence of passing refreshed tests. The original test file had only four tests and omitted full request contracts for initialization, finalization, evidence, malformed responses, raw-error redaction and bounded response streams.

No provider calls, OAuth exchanges, media transfers or publications were performed. Source verification used official public documentation only. Manual protocol reasoning identified exact reproducible boundary cases above; no new test or production code was written. Later review must rerun refreshed deterministic tests and examine the completed durable workflow, OAuth verification/refresh/revoke/identity resolution, effect fencing, media constraints, grant/creator-info/disclosure checks, evidence persistence and reconciliation together.

Positive checkpoint observations: transport uses HTTPS allowlists, rejects URL userinfo and disables automatic redirects; Instagram publish requires FINISHED; YouTube chunk generation enforces 256KiB nonfinal alignment; LinkedIn reads bind returned video and post URNs; TikTok init/upload does not itself assert Published; status-only HTTP error wording avoids raw provider bodies. LinkedIn's omitted explicit viewContext is not a defect: official default is READER [S8]. None of these positives resolves the findings or constitutes live-provider acceptance.

## Official references inspected

- S1: https://developers.tiktok.com/docs/en/content-posting-api-reference-upload-video — inbox init endpoint/schema.
- S2: https://developers.tiktok.com/docs/en/content-posting-api-media-transfer-guide — floor chunk arithmetic, merged final tail and upload response semantics.
- S3: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api?view=li-lms-2026-01 — uploadToken binding, ordered opaque ETags, signed upload URLs. Rechecked current 2026-07/09 search results for the same protocol. Deployment still needs its configured supported version.
- S4: https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol — authenticated PUT, interrupted-upload empty PUT, 308 Range and exact resume boundary.
- S5: https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post — error.code=ok, creator privacy options and commercial/AI flags.
- S6: https://developers.google.com/youtube/data/reference/rest/v3/videos — uploadStatus, processingStatus and disclosure fields; source search directly verified uploadStatus failure/rejection vocabulary. Disclosure field verification is specifically required before implementation release.
- S7: https://developers.tiktok.com/docs/en/content-posting-api-reference-get-video-status — authoritative status endpoint and public/inbox distinctions.
- S8: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api?view=li-lms-2026-10 — encoded URNs and default READER view.

## Bounded fix recheck addendum — 17:13 UTC

Luna applied fixes while this report was being authored. This addendum supersedes the original findings' current-status implications only for the exact code portions explicitly verified below; the historical checkpoint findings remain evidence of what required correction. A fresh full-domain review must use a stable final diff rather than treating these concurrent reads as its gate.

At 17:13:41 UTC, rerunning the same provider test command independently produced **6/6 tests passing** (one file, 322ms). This reviewer also transpiled the actual current transport in memory and used an injected fetcher to confirm that a YouTube 308 response reaches the caller. No file or network request was created by that transport check. An attempted custom-port LinkedIn sibling-origin request was rejected by the revised allowlist before the injected fetcher; that diagnostic script exited on the expected rejection rather than being a formal test assertion.

| Finding | Verified revised code / remaining work |
| --- | --- |
| PROV-01 | Exact inbox path corrected; direct-only post_info is now conditional. Code portion addressed. |
| PROV-02 | Floor count and merged-tail algorithm corrected; refreshed fixture covers 15,000,001 bytes. Code portion addressed. |
| PROV-03 | Init/finalize uploadToken carrythrough and bounded opaque receipts implemented; complete contiguous instruction partition now checked. Code portion addressed; receipt/range negative tests still limited. |
| PROV-04 | Bearer token added to chunk and empty status-probe PUTs. Known-session probe implemented. Code portion addressed. |
| PROV-05 | Response bytes are now counted while reading, abort timer remains active until consumption completes, cap is 512,000 bytes. Code portion addressed for real fetch; stalled-body deadline and stream cancellation still need deterministic assertions. |
| PROV-06 | TikTok expected 206/201 and exact cumulative 0-to-end/total acknowledgement implemented; YouTube strict bounded 308 ranges implemented. Code portion addressed within inspected functions; unknown/failure behavior still needs integrated phase tests. |
| PROV-07 | Fetch/body error catch now replaces raw exception text; safe unknown type exists. Sentinel exception and oversized response fixtures pass. Code portion addressed. |
| PROV-08 | LinkedIn wildcard removed in favor of exact origins; signed upload no longer attaches Bearer; documented TikTok upload.us.tiktokapis.com added explicitly. Code portion addressed. |
| PROV-09 | Remains open in inspected provider inputs: no typed effective-disclosure fields or explicit unsupported-disclosure guard. Supported TikTok flags and YouTube synthetic disclosure must be mapped or blocked before send; resource documentation alone does not prove every disclosure field writable by the chosen endpoint/part. |
| PROV-10 | Remains open in inspected code: Instagram returned media id is not matched to requested id; YouTube uploadStatus omitted and failed/terminated/unknown processing values collapse to processing; TikTok real authenticated status adapter, error.code success envelope validation and multiple-ID representation absent from these inspected modules. |

A short-lived fix regression was detected during this recheck: transport rejected every 3xx, making YouTube 308 unreachable. This was relayed immediately and corrected to allow protocol 308 for YouTube without following redirects; the in-memory actual-transport check above verified the correction. A second interim TikTok acknowledgement parser expected chunk-local starts; it was corrected to cumulative start 0 after official response schema verification. Neither interim defect is asserted still open at this addendum snapshot.

**Specific remaining test gap:** current YouTube 308 chunk/probe fixtures inject a fake ProviderTransport directly, bypassing createProviderTransport. Add actual-transport-plus-adapter fixtures for YouTube 308 and final response; TikTok sequential cumulative acknowledgement; all init/finalize method/auth/body contracts; Instagram identity mismatch; known failed/unknown evidence enums; TikTok error envelope and multiple public IDs; and body timeout/cancellation. Six passing tests do not prove those contracts or complete live acceptance.

For reproducible recheck scope, SHA-256 observed after the 17:13 run (relative to `apps/web/src/modules/publishing/infrastructure/`):

| File | SHA-256 |
| --- | --- |
| transport.ts | 13eca6b44932e2717f9584acea12cfd6441c4c909974cb39ece35c5bce98ca90 |
| providers/tiktok.ts | 5792105ca650ac7363dc996f8a68460cecca14e4619f736dbce7413cd029c910 |
| providers/youtube.ts | 92bf7ae41a75d7d6b0c8387b21b494be5414e074f3630132f706918810ec41fa |
| providers/instagram.ts | d517e28414d24916221232181595566a5e2b7ed35ebb1175ef40a7b6f994e560 |
| providers/linkedin.ts | 11cc1c2b709930d0aab83b363129df5ed1b817c384af0367e572cf1e5dd99580 |
| providers/providers.test.ts | b42c9c84c12904775178be1947ed263264ad0955e7280e2b5abdd733d2538e6e |

Stop point agreed with coordinator: report the above verified conditions and remaining findings, then pause while the implementer completes application/OAuth/jobs. No inference of public posting, live OAuth success, configured provider availability or whole-domain readiness is made.
