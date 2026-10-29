# MVP provider access: operator setup checklist

29 October 2026. Documentation only; no accounts, credentials, network calls or configuration were created/read/changed. Adapter/configuration source inspected in `/workspace/slowlane-cloud-master`, observed source checkpoint `68215b93c9701b19bc0b5dffb56af28ae199611e`; the guide is committed separately in the pilot-plan worktree. These are actual source variable names, not a claim that every runtime is already bound.

Slowlane access is **FREE pilot**; no paid Slowlane subscription, Stripe account or supplier payment setup is required. Provisioning means connecting existing social accounts through Publishing's same five held+active connection slots. Supplier offers/orders/purchases/delivery are deferred. Third-party APIs may still charge their account owner; no paid provider execution, ad spending or public posting is authorized by this guide.

## 1. Give the operator this small handoff first

- [ ] Attach the newly configured cloud environment to the task. The previous spec32 environment had only Clerk/DB configuration and Clerk hosts returned CONNECT403. The user reports an updated configuration; attachment and fresh verification are pending. Do not assume the new environment has the old failure or ask for all credentials again.
- [ ] Choose one stable public HTTPS test origin and put it in `APP_ORIGIN`, for example `https://slowlane-test.example.org` (example only). This exact origin must serve the app, browser session and callbacks. Register callbacks below in vendor consoles; a hostname allowance alone does not expose a listening app publicly. Do not rotate the hostname mid-OAuth flow.
- [ ] Use a fresh isolated test database with Root's admitted schema and verified database identity. `DATABASE_URL` and `DATABASE_URL_UNPOOLED` must target that test database. Do not use inherited production DB configuration or run an automatic migration against it.
- [ ] Reuse the actual Clerk TEST application already configured: `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, permitted application origin and `/sign-in` / `/sign-up` redirects. Retain two genuine test users for owner/member/isolation checks. No email/password/session cookie should be pasted into this document or chat.
- [ ] Have the operator enter secrets directly in the attached environment's secret store, never committed files or screenshots. Return only variable-name presence, nonsecret app/account IDs, exact callback URLs, approved hostnames and any vendor permission/test-mode restriction.
- [ ] Record each provider's actual test mode and billing status. A free account/credit is not proof of zero-cost execution. For any metered operation provide a concrete currency/minor-unit ceiling and request count before a separately authorized run; if no free/test allowance exists, leave execution pending.

Recommended order: origin/Clerk → locally generated secrets → S3 small upload → four OAuth connections → read-only research/metrics → custom gateway/analysis code handoff → separately authorized generation/publication/ad test. This gets useful independent evidence without waiting for every provider.

## 2. Secrets the operator generates locally (no vendor account needed)

Generate independent cryptographically random values in a secure secret manager; do not reuse Clerk/vendor keys. Keep values stable across app restarts and workers. This guide intentionally supplies no secret-generation command that prints plaintext.

| Variable | Required format / use |
| --- | --- |
| `PUBLISHING_KEYRING_ACTIVE_ID` | Nonsecret key ID,1–64 letters/digits/`.`/`_`/`-`; identifies an entry below. |
| `PUBLISHING_KEYRING_KEYS` | Secret JSON object mapping key IDs to canonical base64-encoded **32-byte** keys;1–8 entries. Active ID must exist. Protect and retain old keys when rotating so existing credentials remain decryptable. |
| `CREATIVE_MEDIA_SESSION_SECRET` | Independent random secret at least32 UTF-8 bytes; signs bounded upload sessions. |
| `INTERNAL_JOB_TOKEN` | Independent strong random server-only bearer token, shared by the app and authorized runner; never browser configuration. |
| `INTERNAL_JOB_SCOPES` | Comma-separated explicit enabled purposes. Enable only required handlers, such as `creative.jobs.run`, `intelligence.jobs.run`, `planning.jobs.run`, `publishing.jobs.run`, `advertising.jobs.run`, `performance.jobs.run`. Do not enable deferred purchase/invitation work merely to test setup. Scope enablement does not authorize live external effects. |
| `INTELLIGENCE_IDEMPOTENCY_HMAC_KEY` | Independent random HMAC secret for research intent/provenance. |
| `PLANNING_CURSOR_SECRET` | Independent random pagination-signing secret; avoids relying on the current Clerk-secret fallback. |
| `PERFORMANCE_LINKAGE_HMAC_KEY` | Independent random secret at least32 characters for consent-scoped attribution tokens. Does not itself create attribution source authority. |

Meta ads' `MetaOAuthConfig.sessionBindingSecret` is also a locally generated secret **when its missing production composition is implemented**. There is currently no actual environment variable for it; do not invent a `META_ADS_*` variable and expect it to work.

## 3. Private S3-compatible media storage

Use an existing dedicated **private test bucket**, not a production media bucket. Obtain the bucket's actual API endpoint, region and scoped access credentials from its operator. It must support S3 multipart uploads, signed UploadPart requests, ListParts, HEAD/GET/range reads, object versions and bounded deletion/abort reconciliation. Verify compatibility with the real adapter; “S3-compatible” alone is insufficient.

| Actual configuration | Operator action |
| --- | --- |
| `CREATIVE_MEDIA_S3_BUCKET` | Dedicated test bucket name. |
| `AWS_REGION` (fallback `AWS_DEFAULT_REGION`) | Actual bucket region/signing region required by that service. |
| `CREATIVE_MEDIA_S3_ENDPOINT` | Custom HTTPS endpoint for non-AWS S3; omit for normal AWS endpoint resolution. The env factory does not expose a force-path-style switch, so an endpoint requiring that option needs a code amendment. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Scoped credential pair; `AWS_SESSION_TOKEN` only for actual temporary credentials. Default AWS credential-chain identity is also possible when deliberately provisioned by the operator. |
| `CREATIVE_MEDIA_SESSION_SECRET` | Locally generated secret from section2. |

Enable bucket versioning and scope the credential to the test bucket/private object prefix and required multipart/read/version-cleanup operations. Configure browser CORS for the exact `APP_ORIGIN`: presigned part upload PUT and required request headers, exposing `ETag`; include actual checksum headers if the selected signing path uses them. Confirm an8MiB part can upload directly from the browser; application routes exchange small JSON controls, not the whole media file. Approve the exact bucket endpoint/presigned hostname for browser/server egress; do not make the bucket public.

Host dependencies also need actual `ffprobe`, `ffmpeg`, ImageMagick `identify`/`convert`, `bwrap` and `prlimit`. Optional path overrides are `CREATIVE_FFPROBE_PATH`, `CREATIVE_FFMPEG_PATH`, `CREATIVE_IDENTIFY_PATH`, `CREATIVE_CONVERT_PATH`, `CREATIVE_BWRAP_PATH`, `CREATIVE_PRLIMIT_PATH`. Credentials cannot replace missing decoder/sandbox binaries or the pending real quota composition.

**Small real check after composition/schema gates:** upload one tiny permitted PNG through the actual browser flow; observe private immutable object/version, real decoded ready media record and measured byte usage; reload and privately preview it; delete only the owned test object through normal cleanup and verify capacity reconciliation. Bucket/API charges, if any, need the operator's concrete test ceiling first.

## 4. Replicate image/video generation and persona training

Obtain access to an existing Replicate test/project account and its actual API token. Choose model versions from that account's available models and confirm their real input schema, output format and price before enabling. No model/version is preselected or free by this guide.

- `REPLICATE_API_TOKEN`: vendor-issued token.
- `CREATIVE_REPLICATE_IMAGE_VERSION`, `CREATIVE_REPLICATE_VIDEO_VERSION`: actual immutable Replicate version hashes, not display names. Product model keys in the adapter are `replicate-image` and `replicate-video`.
- `CREATIVE_REPLICATE_IMAGE_OPTION_KEYS`, `CREATIVE_REPLICATE_VIDEO_OPTION_KEYS`: comma-separated model input option names explicitly allowed through; match the selected model. The env factory uses the default prompt mapping; a model needing a different prompt field needs explicit reviewed adapter configuration.
- `CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION=enabled`: only after an operator procedure can resolve a timed-out submit without a blind duplicate. Without this the adapter advertises no capability. This flag is not spend permission or evidence of idempotent provider submission.
- If persona training is included: actual `CREATIVE_REPLICATE_TRAINING_MODEL_OWNER`, `CREATIVE_REPLICATE_TRAINING_MODEL_NAME`, `CREATIVE_REPLICATE_TRAINING_MODEL_VERSION`, `CREATIVE_REPLICATE_TRAINING_DESTINATION_OWNER`, `CREATIVE_REPLICATE_TRAINING_DESTINATION_NAME`, `CREATIVE_REPLICATE_TRAINING_DATA_FIELD`, optional `CREATIVE_REPLICATE_TRAINING_OPTION_KEYS`; `CREATIVE_REPLICATE_TRAINING_INPUT_ORIGINS` is a comma-separated allowlist of actual HTTPS dataset origins. The destination must belong to an account with write authority. Training factory existence does not establish its default app/UI binding.

Approve `api.replicate.com` and actual artifact hosts `replicate.delivery` / returned subdomains ending `.replicate.delivery`, plus only the selected dataset origins. Replicate download code rejects arbitrary artifact origins; do not relax it to accept an unexpected provider redirect.

**Small real check:** one explicitly budgeted single image prediction, poll the genuine operation, materialize/probe it into private storage, reload its usable output and verify one action plus actual bytes settled once. Video/training need separate bounded operations and their own concrete ceilings. These may incur vendor charges even during a FREE Slowlane pilot: no paid request is authorized until the test mode/credit/ceiling is concrete and separately approved. Config alone cannot bypass currently unbound generation quota/materialization/source authorization.

## 5. Meta Ad Library and Tavily research

| Family | What to obtain/configure | First small genuine result |
| --- | --- | --- |
| Meta Ad Library | Eligible Meta developer/app/user access to Ad Library for the target countries/content, `META_AD_LIBRARY_ACCESS_TOKEN`, `META_AD_LIBRARY_API_VERSION` (supported `vN.N` API version), `META_AD_LIBRARY_COUNTRIES` (comma-separated actual country codes), and `META_AD_LIBRARY_RIGHTS_CONFIRMED=true` only after the operator confirms access/usage rights. Use one real numeric Meta Page ID, not a local competitor UUID in the vendor field. | Research one known Page; receive actual `ads_archive` response and persist its sanitized source evidence. A valid empty response proves access only; choose a known eligible Page/result to prove useful evidence retrieval. |
| Tavily | Existing Tavily account/project with actual `TAVILY_API_KEY` and a confirmed test/free allowance or finite cost ceiling. | One short `customer_sources` query; persist at least one genuine returned title/URL/content observation, then reload in the app. Adapter requests at most10 results. |

Enable `INTELLIGENCE_RUNNER_ENABLED=true` only with configured authorized runner, `INTERNAL_JOB_TOKEN`, `intelligence.jobs.run`, HMAC key and reviewed policy/privacy bindings. Approve `graph.facebook.com` and `api.tavily.com`. Source links returned in evidence are not authority to crawl arbitrary hosts. The existing runtime's `billingReady`/`privacyReady`/`analysisReady` gates require actual implementation binding; setting vendor keys is not sufficient to turn these booleans true.

## 6. Relay gateway and research analysis: precise operator/developer handoff

Relay is an implemented **custom HTTP JSON protocol**, not a direct OpenAI/Anthropic chat endpoint. Configure `PLANNING_RELAY_GATEWAY_URL` as the existing gateway's HTTPS base URL, `PLANNING_RELAY_GATEWAY_TOKEN` as its issued bearer credential, and `PLANNING_RELAY_GATEWAY_MODEL` as its actual allowed model ID (`PLANNING_RELAY_MODEL` is the fallback). Approve exactly that gateway hostname.

The service must implement POST `<base>/v1/relay/requests` with bearer auth and `idempotency-key`; body has `requestId`, `attemptId`, `kind` (`chat|angle_suggestion`), `model`, `input`. It must also implement GET `<base>/v1/relay/requests/{operationId}` to reconcile uncertain results. JSON response requires actual `operationId` and state `pending|completed|confirmed_no_execution|unknown`. Completed needs `output` plus `billableDelivery:{reference,units}` with genuine authoritative reference and finite nonnegative units. It must preserve one stable operation on retry and provide truthful no-execution/unknown outcomes. The application must additionally bind pilot admission/current authorization, bounded tokens and durable terminal evidence; the current default Relay runtime is unavailable even with a configured endpoint.

**Operator action:** provide an existing service matching this protocol and its nonsecret contract/model/test-mode details. If none exists, assign the small gateway adapter/service implementation; do not point the variable at `api.openai.com` or create an `OPENAI_API_KEY` and expect this source to consume it. The upstream provider/service choice is genuinely missing. After implementation, a first real bounded chat must persist/reload one usable response and reconcile its operation by GET without a second model call. A real model call needs an explicit token/request/cost ceiling or verified no-charge test allowance.

Intelligence `customer_analysis`/`trends` currently has **no concrete analysis adapter or environment credential mapping**: worker source returns `analysis_provider_not_configured`, `analysisReady:false`. It cannot be enabled by inventing `INTELLIGENCE_ANALYSIS_API_KEY`. Developer must select/implement an actual analysis provider protocol, source-evidence authorization, structured result schema, token/fanout limits and real usage/provenance before operator setup can be finalized. The same gateway may be reused only after an explicit implemented contract. First real proof should analyze one genuine permitted evidence item into one persisted sourced insight, with actual provider operation/usage and no fabricated delivery.

OpenAI credential skill was checked for this guide: its documentation-only exclusion applies; no OpenAI account/key selection, credential inspection or API setup was performed. If future implementation selects OpenAI, follow its secure key decision/provisioning workflow then; this guide does not make that provider choice.

## 7. Four existing-account OAuth integrations

Set section2's keyring and `APP_ORIGIN` first. In each vendor console register the exact corresponding callback below (substitute the chosen HTTPS origin; no workspace UUID belongs in this callback). Use vendor app-role/test users and accounts you control, with the required products/permissions actually granted. A pending app review cannot be solved by changing Slowlane flags.

| Provider | Existing account/app prerequisite and exact variables | Callback suffix; permissions currently requested by source |
| --- | --- | --- |
| TikTok | TikTok developer application with Login/Content Posting access and authorized test creator; `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`. Verify actual test-mode restrictions with the console. | `/api/publishing/connections/tiktok/callback`; `user.info.basic`, `video.publish`, `video.upload`. |
| Instagram | Meta developer app, app-role test user and accessible Facebook Page linked to the Instagram professional/business account returned by `/me/accounts`; `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION`. This source uses Facebook Login/Graph, not an interchangeable Instagram-login-only app. | `/api/publishing/connections/instagram/callback`; `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`. |
| YouTube | Google Cloud OAuth web client, enabled YouTube Data API, configured consent-screen/test users and a real channel owned by the user; `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. | `/api/publishing/connections/youtube/callback`; currently only `https://www.googleapis.com/auth/youtube.upload`. Account discovery calls `channels?mine=true`; verify granted scope supports that call, and amend requested read permissions if the real provider denies it. |
| LinkedIn | LinkedIn developer app with actual Sign In/OpenID and social posting product access; authorized member and, for organization publishing, real administrator role/product approval; `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_VERSION` (supported six-digit `YYYYMM`). | `/api/publishing/connections/linkedin/callback`; `openid`, `profile`, `w_member_social`, `w_organization_social`. Current source requests organization permission even for member discovery; unavailable product permission requires a reviewed mode/scopes amendment, not an invented console grant. |

**First real operation for each:** sign in as the test workspace owner → connect → vendor consent → actual callback/exchange → select a genuine discovered account if needed → reload persistent connected state and encrypted credential reference. Replay the callback and confirm no duplicate connection/capacity consumption. Repeat via Provisioning existing-account entry using the SAME Publishing connection and five-slot capacity. This OAuth proof is useful independently of publication.

Publishing separate publication acceptance needs one explicitly authorized harmless owned test asset per provider/mode, real provider status/readback and quota settlement. Use actual vendor-supported private/test visibility only if the adapter supports it; do not assume a production post is private. Public upload/posting remains unauthorized here. TikTok inbox handoff alone does not prove direct publication. The current Publishing composition has `billingCapacity:null`; real capacity/owner-callback wiring is still a code prerequisite and cannot be fixed by credentials.

## 8. Meta advertising: test account first, no live spend

Obtain an actual Meta developer app and authorized user/test ad account for Marketing API, with `ads_read` and `ads_management`, real account currency/timezone/status and permission to its test Page/creative assets. Populate actual `META_ADS_APP_ID`, `META_ADS_APP_SECRET`, `META_ADS_API_VERSION=v26.0` (the inspected adapter's exact supported version). These are separate configuration names from organic Instagram's `META_APP_*`; do not assume either app has the other's granted permissions.

The implemented Meta OAuth factory requires app ID/secret, exact HTTPS `redirectUri`, `redirectKey`, `confidentialFlowApproved`, session-binding secret and durable encrypted secret store. **It has no production instantiation/callback route/config mapping in inspected source.** Developer must bind and publish the exact callback URL before an operator registers it. There is no working `META_ADS_REDIRECT_URI` env switch to supply today. Default launch composition also has unavailable credential/Planning/policy ports. Registering an app does not implement those bindings.

**First small genuine check:** after wiring, OAuth/discover/select the actual test ad account and reload its provider-verified currency/timezone/access. Then separately authorized paused-object creation/readback can prove real object binding without activation. Full included activation acceptance requires a genuine vendor test account/mode documented to prevent spend while exercising activation. If the vendor offers no such environment, record that specific limitation; do not activate a real account or treat a mocked ACTIVE response as acceptance. Any proposed live alternative needs a separately explicit currency/daily/lifetime total ceiling and authority; none is granted here.

## 9. Metrics and attribution: real data source, not a fake token

The implemented native metrics adapters are **YouTube Analytics v2** and **Meta Ads Insights**. TikTok/Instagram/LinkedIn metric labels/types do not establish live adapters. Provide a genuinely owned channel/ad account with a known reportable historical interval; reading existing history needs no new spend. Zero rows are legitimate empty coverage, not invented observations.

- YouTube: enable YouTube Analytics API for the same Google project, obtain real channel authority and `https://www.googleapis.com/auth/yt-analytics.readonly`. The current Publishing OAuth request omits this scope; developer must implement consent/scope expansion and owner credential binding before the operator reconnects. The metrics source must bind actual Publishing account UUID/external channel ID, configuration/upstream revisions and `youtube_analytics_v2`; there is no independent `YOUTUBE_METRICS_TOKEN` variable.
- Meta: source binds actual Advertising-owned account UUID/external `act_...` ID, approved API version, genuine account reporting timezone and current credential authority under `meta_ads_insights`. Use granted `ads_read`; do not paste a browser token into a fake source row. Source-configuration/credential ports must be bound to the actual owner domains.
- **First real metric proof:** sync one known complete historical day through the authorized worker, persist genuine observation/coverage/provider-as-of, and reload the same value/coverage in Analytics; replay without duplicate observations. Actual source records and consent/version fences must be configured, not merely environment keys.

Attribution requires an authorized server-side source you operate (test website/backend/event sender), current workspace consent and a real observed test visit/conversion. Set `PERFORMANCE_LINKAGE_HMAC_KEY`; operator and developer configure `PERFORMANCE_SOURCE_IMPORT_GRANTS` as a secret JSON array with exact `sourceId`, `workspaceId`, `initiatorUserId`, `tokenNamespaceId` (UUID or null), `enabled`, permitted operations (`touchpoints|conversions|adjustments`) and an independent per-source **64-character lowercase hex secret**. These are grants for real persisted authorized sources, not permission to create arbitrary source/owner IDs. Limit the grant to one owned test source and only required operations; pair with genuine `performance.jobs.run` authority and current owner/consent.

The real signed import routes are `/api/workspaces/{workspaceId}/performance/touchpoints/import`, `/conversions/import` and `/conversions/adjustments/import` under the same prefix. Sender must implement the source signature contract (method/path/source/nonce/body hash/timestamp/idempotency), not a browser analytics snippet or unsigned POST. Header names are `x-performance-source-id`, `x-performance-timestamp`, `x-performance-nonce`, `x-performance-signature`, `idempotency-key`; use the actual `canonicalSourceImportMessage`/HMAC-SHA256 contract, exact raw body bytes and current timestamp/nonce validation. **First proof:** one real test visit/touchpoint and matching genuine test conversion from that sender, import/read back once, reject exact nonce replay/foreign workspace and stop linkage after consent revoke. Keep the test source and actor IDs in a private operator handoff. The legacy `/api/performance/...` endpoints and unavailable authority defaults are not substitutes for the signed flow.

## 10. Network approval and finish receipt

Approve these exact used HTTPS hostnames at the environment/browser boundary; vendor identity/consent browser navigation and server API requests are distinct. If the attached runtime reports CONNECT403, request the specific legitimate host through its configuration owner; do not bypass the proxy/TLS checks or infer a bad key.

| Family | Hosts to supply to the environment operator |
| --- | --- |
| App/auth | Chosen public app hostname; actual Clerk instance/frontend/API hostnames from the configured TEST app (do not guess names or print keys). |
| Storage/generation | Actual test bucket endpoint and actual presigned host; `api.replicate.com`; actual returned `replicate.delivery` subdomain; selected training dataset origin only if needed. |
| Research/gateway | `graph.facebook.com`, `api.tavily.com`, exact operator-selected Relay gateway host. New analysis provider hosts only after an adapter is chosen. |
| TikTok | Browser `www.tiktok.com`; server `open.tiktokapis.com`, `open-upload.tiktokapis.com`, `upload.us.tiktokapis.com`. |
| Meta organic/ads | Browser `www.facebook.com`; server `graph.facebook.com`; provider-controlled media fetch of authorized upload URL requires the chosen storage/app origin reachable by Meta. |
| Google/YouTube | Browser `accounts.google.com`; server `oauth2.googleapis.com`, `www.googleapis.com`, `youtube.googleapis.com`, `upload.youtube.com`; metrics `youtubeanalytics.googleapis.com`. |
| LinkedIn | `www.linkedin.com`, `api.linkedin.com`, `media-upload.linkedin.com`. |

These mirror source protocol/transport hosts, not a wildcard Internet grant. Upload URLs outside each adapter's fixed allowlist need a reviewed compatibility amendment; adding a network allowance alone does not change code security checks. Vendor console/CDN/browser dependencies can differ; approve observed legitimate required hosts explicitly after inspecting the actual flow.

Return a compact setup receipt: attached environment ID; exact test origin/callback registrations; nonsecret provider app/account/model/version IDs; **presence only** of required variable names; allowed host list; actual granted scopes/test mode; one planned finite acceptance operation and any concrete cost ceiling; remaining code handoff owner. Never return tokens, keyring JSON, presigned URLs, OAuth codes or full request URLs carrying tokens. Real provider success remains unverified until its actual operation/result receipt exists on the final source/schema/policy pin.

The developer handoffs are finite: pilot/metadata admission and real quota bindings; Creative materialization/probe/training composition; Relay gateway service/authorization and missing Intelligence analysis adapter; Publishing capacity and scope compatibility; Meta ads OAuth/default ports; Performance owner source/credential/consent bindings. They can proceed independently while an operator prepares the accounts above. No supplier funding or paid Slowlane subscription belongs on that list.

Source references: `modules/creative/infrastructure/{runtime,media/s3-private-storage,media/decoded-media-probe,providers/replicate-provider,providers/replicate-artifact,providers/replicate-training-provider}.ts`; `modules/intelligence/infrastructure/{runtime,worker-runtime,providers/meta-ad-library,providers/tavily-search}.ts`; `modules/planning/infrastructure/{relay-runtime,relay-gateway}.ts`; `modules/publishing/{composition,infrastructure/oauth-protocols,infrastructure/transport,infrastructure/secrets,application/oauth-connections}.ts`; `modules/advertising/{infrastructure/meta-oauth,infrastructure/meta-provider,application/server-composition}.ts`; `modules/performance/{infrastructure/provider-adapter,infrastructure/source-configuration,infrastructure/source-connection,presentation/signed-import-route,domain/source-import-signature}.ts`; actual callback/import routes; `lib/{api/route,jobs/service}.ts`. Paths are relative to `apps/web/src`.
