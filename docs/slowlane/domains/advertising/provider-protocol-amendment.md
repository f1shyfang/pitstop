# Meta provider protocol amendment

Status: Sol-authored focused amendment awaiting independent GPT-6.1 Sol medium review. The implementation worker must keep OAuth start and the affected provider workflow gated until this amendment is independently approved.
Author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning.
Amends: technical-spec.md `74151b16e6ee37f8219802691b1f172b579beaa1` and implementation-plan.md `19d488dac2e10290e341d797419891fccfa60423`, under root's focused implementation instruction. Approved planning provenance remains in implementation-plan-review.md `503ae58d061cd247a8a8785c2a15d3c72ae4aab4`.

## Narrow decision

For the selected confidential-server Meta Marketing account authorization integration, permit Meta's documented authorization-code dialog/token-exchange flow with the anti-CSRF/session/redirect controls below. PKCE is required only when documented provider support and applicability to this exact app/flow have been verified. Do not invent code_challenge/code_verifier parameters, claim universal Meta PKCE absence, or represent state as cryptographically equivalent to PKCE.

An official Meta page titled “OIDC Code Flow with PKCE for Manually Built Facebook Login” exists in search results, but its contents and applicability to this Marketing account flow could not be retrieved due to throttling. That is an explicit research limitation, not evidence PKCE is unsupported. The approved alternative is a confidential-server code flow, not a browser/public-client flow or implicit token grant. If the configured Meta app product requires a different flow or PKCE, block that configuration until verified and implemented.

This amendment supersedes the unconditional generic PKCE-verifier storage/start gate in the earlier specification for this selected confidential flow only. Make verifier secret reference nullable with an explicit flow_mode (`confidential_code` or a later verified PKCE mode); never manufacture a verifier. All existing tenancy, exact snapshot, dispatch, reconciliation, secret access and unavailable-state rules remain binding.

## Required confidential-server authorization controls

1. Start requires an authenticated actor with current Advertising manage authority in the resolved workspace, using Identity's origin/CSRF policy. Generate >=256-bit cryptographically random state. Persist only its hash with actor, workspace, provider, exact configured redirect URI, flow mode, creation/expiry and single-use status. Expiry is 10 minutes. The flow cannot accept a browser-provided workspace/actor override.
2. Build the authorization URL using configured/pinned Meta HTTPS host, explicitly configured API version, app/client ID, required allowlisted permissions, response_type=code, exact configured redirect_uri and state. No client secret in the browser URL. Configuration must match the Meta app's registered redirect; no wildcard, open redirect or arbitrary callback origin. Do not derive the origin from untrusted forwarded headers.
3. Callback endpoint must be reached at that exact configured scheme/host/path. Validate trusted deployment origin/forwarded-header handling and configured redirect identity; do not require a same-origin HTTP Origin header on the provider's top-level redirect, since it may be absent. State is the anti-CSRF correlation, with authenticated initiating-session/actor matching and fresh workspace manage-authority recheck.
4. Reject missing/oversized/malformed/expired/replayed state, provider mismatch, wrong actor/session/workspace, denied consent and unexpected callback destination. Atomically consume valid state once before token exchange. Record a safe consumed/failure status. A crash or uncertain exchange requires restarting authorization, never replaying the same callback/code. Use constant-time digest comparison where applicable; no raw state/code in logs.
5. Exchange code only on the server over TLS to the pinned provider token endpoint using confidential client credentials and the identical redirect_uri. App secret comes through approved server-side secret configuration; access/refresh tokens go immediately into approved secret storage. Domain rows retain opaque references only. Exchange/verification runs outside database transactions; bounded transport and safe error redaction apply.
6. Verify provider subject and permissions, discover accessible ad accounts through that verified connection, and require explicit selection. Recheck authenticated initiating actor/workspace manage authority and account ownership/access immediately before attaching a selected account. Never attach callback-provided external account identifiers without discovery/verification; preserve initial cross-workspace no-reassignment policy.
7. Raw state/code may traverse only the required authorization URL/callback. Suppress query strings in request/error/access logs, analytics and traces; callback returns no general JSON containing code/state/token/vault reference. Use no-store and no-referrer on callback response, then redirect to an allowlisted clean same-site UI URL. PKCE verifier (if a verified mode later exists), client secret, tokens and vault references never reach the browser or logs.
8. Missing app credentials, exact redirect configuration, app permissions, secret storage or verified flow compatibility yields explicit configuration-required/provider-unavailable. Draft CRUD remains available. No success fixture replaces any of these controls.

## Paused creation and truthful outcomes

The configurable Meta adapter must request `status=PAUSED` for campaign creation and for every supported delivery-enabled ad-set/ad creation step; never omit the status and rely on a provider default. Reject an unsupported request that would activate delivery. No activation/update-to-ACTIVE endpoint, scheduled activation or implicit follow-up activation is included in this implementation. Persist the intended paused status in the immutable reviewed snapshot and deterministic HTTP expectations.

Paused remote object creation is still a real external write and requires human confirmation, durable operations and full duplicate/unknown-outcome safeguards. Development verification uses deterministic HTTP transport only and does not create even paused objects in a live account. “No live effects” here means no live delivery/activation/spend is permitted; do not claim actual remote creation is effect-free.

Provider acceptance of a complete paused hierarchy means “Provider accepted · Paused” after authoritative evidence; it is not active delivery, an impression, spend, billable generation or proven zero historical spend. If acceptance is known but paused status is unverified, label “Provider accepted · Delivery status unknown”; never infer paused/active status. Remote status discrepancies are visible and block any further mutation; no automatic attempt to repair them by activation. All accepted campaigns remain ineligible for another review/launch as already specified. Partial or ambiguous creation remains reconciliation-required; missing remote lookup cannot reopen a campaign while an old dispatcher might still send.

## Mandatory tests and gate

- Authorization URL has exact origin/redirect/code flow, state entropy and configured version; client secret absent; PKCE parameters absent for confidential_code and present only in a documented enabled mode.
- State actor/workspace/provider/session binding, 10-minute expiry, atomic single consumption/concurrent callbacks, wrong origin/path/redirect, absent Origin on valid provider callback, denied consent, revoked actor before attachment.
- Token exchange executes server-side with exact redirect, credential redaction and vault-reference-only persistence. Exchange crash/replay restarts authorization; no token/state/code leakage through JSON/logs/redirect targets.
- Verified provider account discovery/explicit selection and cross-workspace account conflict; missing configuration fails closed while offline draft CRUD works.
- Actual Meta adapter transport tests assert explicit PAUSED campaign/ad-set/ad payloads and zero activation calls; full/partial/unknown provider outcomes produce accurate accepted-paused/unknown/reconciliation states and retain accepted-campaign relaunch block.
- No live OAuth/creation/activation/spend in test evidence. Missing credentials block live acceptance claims, not configurable adapter code or deterministic tests.

Independent GPT-6.1 Sol medium review is required before enabling the affected implementation. Root relays approval and implementation worker then continues under the already approved plan/conditional GO; GPT-6 Luna high remains the implementation author and fresh Sol medium the code reviewer.

## Official sources and retrieval limits

Only official Meta documentation, Meta-owned SDK source and Meta's official API collection are used. Protocol controls above are application requirements; source absence is not treated as proof.

- Meta manual login flow: https://developers.facebook.com/docs/facebook-login/manually-build-a-login-flow ; current indexed destination https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow . Worker verified the official manual authorization-code-flow source through search; author's direct retrieval returned HTTP 429.
- Meta access-token guide: https://developers.facebook.com/docs/facebook-login/guides/access-tokens ; current indexed destination https://developers.facebook.com/documentation/facebook-login/guides/access-tokens . Worker supplied this official source; no claim of live token exchange verification.
- Meta Login Security: https://developers.facebook.com/documentation/facebook-login/security . Author's direct retrieval returned HTTP 429; controls above remain mandatory.
- Meta OIDC/PKCE page: https://developers.facebook.com/documentation/facebook-login/guides/advanced/oidc-token . Official search result title observed; body retrieval HTTP 429; exact applicability unverified.
- Meta-owned Business SDK campaign statuses: https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/campaign.py . Author inspected official source, including configured_status/effective_status/status PAUSED enumerations. This supports distinct configured/delivery status concepts, not a claim of live delivery verification or chosen API-version compatibility.
- Meta-owned API sample: https://github.com/fbsamples/marketing-api-samples/blob/master/samples/samplecode/adcreation.py . Official sample shows paused campaign creation; historical sample is corroboration only, not authority for current objective/budget field mappings.
- Meta official Marketing API Postman collection: https://www.postman.com/meta/facebook-marketing-api/ . Worker inspected ad creation with status=PAUSED and hierarchy; author's direct collection retrieval timed out. Current request field/version compatibility remains an implementation evidence obligation.

No third-party tutorial is used as protocol authority. Record the selected API version and exact official field documentation with the adapter tests; do not generalize historical examples to unsupported current behavior.
