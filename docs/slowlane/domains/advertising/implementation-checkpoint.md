# Paid Advertising implementation checkpoint

Status: DRAFT — activation adapter and policy checkpoint. Not an integrated or complete domain.
Implementation model: GPT-6 Luna, high reasoning. Branch base: `503ae58d061cd247a8a8785c2a15d3c72ae4aab4`.

## Included in this checkpoint

- Domain types, exact decimal-to-minor-unit parsing/formatting, schedule and HTTPS destination validation, stable hierarchy snapshot canonicalization.
- Drizzle table mappings for connections, accounts, campaigns, ad sets, ads, immutable reviews/operations/steps, remote objects, OAuth states, opaque account selections and audit events.
- Migration `apps/web/drizzle/0008_advertising.sql` with workspace/parent composite foreign keys, tenant-aware uniqueness, input/state checks, claim indexes and triggers protecting immutable review/operation request evidence and append-only audit rows. Shared migration journal/schema registry is intentionally not modified.
- Configurable Meta Graph v26.0 transport boundary for the reviewed narrow `OUTCOME_TRAFFIC` / campaign-budget / image-link scope. It maps explicit campaign → ad set → creative → ad requests with `PAUSED` status, requires verified provider limits and capabilities at preflight, signs requests with Meta `appsecret_proof`, redacts provider errors, and marks ambiguous responses unknown. No activation request is made by create-paused flow.
- Reviewed activation adapter and policy core: status-only activation steps are ordered ad → ad set → campaign; full provider hierarchy traversal reads every ad-set/ad page (100 page/object bounds), checks exact IDs, account/parent/creative/status/schedule/budget, rejects incomplete/truncated/cyclic/duplicate/untrusted pagination, and records a deterministic fingerprint. Activation review/confirmation policy is separately actor-bound, time-limited, revision/fingerprint/inventory checked, and does not reopen accepted creation. No durable activation repository, API or worker is connected yet.
- Confidential-server Meta OAuth service following the approved focused protocol amendment: 256-bit single-use state, exact configured redirect, confidential code exchange, session-binding HMAC (no raw session ID persistence), verified `ads_read` and `ads_management` grants, server-side account discovery and opaque expiring selections. Secret storage, atomic state/selection persistence, fresh Identity authority checks and exact route composition remain injected contracts; no production binding is enabled here.
- Deterministic unit and HTTP-transport tests; no live OAuth/API call was attempted.

## Verification performed

| Command | Result |
|---|---|
| `pnpm --filter @repo/web exec tsc --noEmit` | Passed. |
| `pnpm --filter @repo/web test` | Passed: 6 files, 45 tests. |
| `pnpm --filter @repo/web typecheck` | Blocked before TypeScript by existing `@repo/env` validation: `DATABASE_URL` is unset. No env file or production setting was read. |
| Migration execution / PGlite / native PostgreSQL concurrency | Not run yet. PGlite is not installed in this checkout; root-run native test setup is not available in this branch checkout. |

## Remaining gates and known scope gaps

- Bind to Identity's actual `getDb`/`AppTx`, authenticated actor/workspace and owner/member authorization, audit, route envelope, CSRF and workspace client contracts. This checkpoint has no API routes or production DB repository adapter, so persistence and authorization are not integrated.
- Bind approved server secret vault and token/account selection lifecycle. Missing approved vault/route ports must continue to return unavailable; no plaintext token storage is present.
- Implement actual transactional draft/hierarchy/review/operation repository methods, bounded authenticated worker with persistent leases/fences, per-step dispatch reservation and reconciliation; then bind fresh authorization, Creative, Planning and Billing checks. Activation remains unimplemented until the separate review and worker path are durable.
- Implement assigned Settings Integrations ad-account entry and reachable offline draft journey using the shared workspace API hook. No shared UI file is changed yet.
- `advertising_account_selections` carries hashes and binding metadata, but its 15-minute expiry, atomic single-use consumption and connection-parent lock protocol must be enforced by the real repository before use.
- The separate reviewed activation amendment is still pending at checkpoint time. Do not treat paused provider acceptance as successful paid delivery or as complete activation support. Activation implementation, if approved, must use its own confirmed snapshot and safeguards.
- The Meta app credentials, app permissions, redirect allowlist, secure secret store, live account, and version-specific provider budget minima/maximums have not been supplied/verified. Live OAuth, account connection, remote creation and spend were not attempted.

## Provider research used

- Meta official Facebook Login manual flow: https://developers.facebook.com/docs/facebook-login/manually-build-a-login-flow
- Meta official access-token guide: https://developers.facebook.com/docs/facebook-login/guides/access-tokens
- Meta official Marketing API Postman workspace and request collection: https://www.postman.com/meta/facebook-marketing-api/ ; the opened ad request showed `status=PAUSED` and the campaign/ad set/creative/ad hierarchy.
- Meta official minimum-budget reference: https://developers.facebook.com/docs/marketing-api/reference/minimum-budget/ (search-indexed content; direct fetch returned HTTP 429 during this turn).
- Meta official generated Business SDK Campaign model: https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/campaign.py .

These sources support the implemented protocol/request boundary only. No live field compatibility, provider limits, credentials, account eligibility or active-delivery capability is claimed by this checkpoint.
