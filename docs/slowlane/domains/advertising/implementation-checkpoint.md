# Paid Advertising implementation checkpoint

Status: DRAFT — offline draft journey plus reviewed provider-safety checkpoint. Not an integrated or complete domain.
Implementation model: GPT-6 Luna, high reasoning. Branch base: `503ae58d061cd247a8a8785c2a15d3c72ae4aab4`.

## Included in this checkpoint

- Domain types, exact decimal-to-minor-unit parsing/formatting, schedule and HTTPS destination validation, stable hierarchy snapshot canonicalization.
- Drizzle table mappings for connections, accounts, campaigns, ad sets, ads, immutable reviews/operations/steps, remote objects, OAuth states, opaque account selections and audit events.
- Migration `apps/web/drizzle/0008_advertising.sql` with workspace/parent composite foreign keys, tenant-aware uniqueness, input/state checks, claim indexes and triggers protecting immutable review/operation request evidence and append-only audit rows. Shared migration journal/schema registry is intentionally not modified.
- Configurable Meta Graph v26.0 transport boundary for the reviewed narrow `OUTCOME_TRAFFIC` / campaign-budget / image-link scope. It maps explicit campaign → ad set → creative → ad requests with `PAUSED` status, requires verified provider limits and capabilities at preflight, signs requests with Meta `appsecret_proof`, redacts provider errors, and marks ambiguous responses unknown. No activation request is made by create-paused flow.
- Reviewed activation adapter and policy core: status-only activation steps are ordered ad → ad set → campaign; full provider hierarchy traversal reads every ad-set/ad page (100 page/object bounds), checks exact IDs, account/parent/creative/status/schedule/budget, rejects incomplete/truncated/cyclic/duplicate/untrusted pagination, and records a deterministic fingerprint. Overall inspection also has an aggregate request/deadline budget. Phase-specific expected states allow the in-progress operation's own children to be active while the campaign remains paused. The activation review binds objective, targeting, placements, creative content, dependency versions, and the accepted effective schedule. Activation is still not exposed through routes until durable wiring is reviewed.
- Confidential-server Meta OAuth service following the approved focused protocol amendment: 256-bit single-use state, exact configured redirect, confidential code exchange, session-binding HMAC (no raw session ID persistence), verified `ads_read` and `ads_management` grants, server-side account discovery and opaque expiring selections. Secret storage, atomic state/selection persistence, fresh Identity authority checks and exact route composition remain injected contracts; no production binding is enabled here.
- Deterministic unit and HTTP-transport tests; no live OAuth/API call was attempted.
- Added transactional repository methods for workspace-scoped offline campaign list/detail/create/update and nested ad-set/ad creation. Mutations require the shared Identity owner role, lock account dependencies before campaigns, lock campaign before child writes, enforce the specified 100 ad-set / 100 ad-set-child / 500 campaign-ad limits, increment campaign revision and invalidate review rows. Partial campaign updates preserve omitted fields; explicit detach/budget clearing is validated, child writes require the expected campaign revision, and unbound creative references fail closed. Disconnected old accounts do not block editing or detaching an unsent draft.
- Added same-origin route handlers using Identity `requireActor`, `withWorkspaceMutation`, `identityRoute`, `guardMutation` and `readJson`. Added the Advertising-owned Settings component using the shared workspace API helper. Its two-hunk authorized Integrations/ad-account import patch is available in `settings-entry.patch`; root will apply it because the connector rejected a full shared settings file upload.
- Added PGlite execution of migration 0008 and repository tests for unattached offline draft persistence/reload, child hierarchy, literal brace copy, disconnected-account edits, and cross-parent database rejection.
- The Settings component clears fetched data when workspace generation changes and when reads fail. The connector rejected a full shared settings file upload; only `settings-entry.patch` is authorized for the two Integrations/ad-account hunks, and root will apply it.

## Verification performed

| Command | Result |
|---|---|
| `pnpm --filter @repo/web exec tsc --noEmit` | Passed in the current local workspace. The workspace includes temporary shared Identity source used for integration checking; root must rerun after integrating the canonical Identity branch. |
| `pnpm --filter @repo/web exec vitest run src/modules/advertising` | Passed: 8 files, 53 tests, including PGlite repository tests, provider safety regressions, activation policy, and durable-operation unit tests. |
| `pnpm --filter @repo/web test` | Earlier checkpoint: 10 files, 54 tests. Not rerun for this update. |
| `pnpm --filter @repo/web typecheck` | Blocked before TypeScript by existing `@repo/env` validation: `DATABASE_URL` is unset. No env file or production setting was read. |
| Migration execution / PGlite | Passed against embedded PGlite for 0008 and repository tests; this does not prove postgres.js or multi-connection locking. |
| Native PostgreSQL concurrency | Pending isolated root PostgreSQL run; not claimed passed. |

## Remaining gates and known scope gaps

- Reachable draft mutations register and append shared Identity audit actions using the same transaction. Root must integrate the latest shared Identity source and rerun compile/integration verification. Other reserved audit actions are for endpoints not yet implemented. Exact action list and request-size limit disposition are recorded in `contract-requests.md`.
- Bind approved server secret vault and token/account selection lifecycle. Missing approved vault/route ports must continue to return unavailable; no plaintext token storage is present.
- Complete nested update/archive methods, bind transactional immutable review/confirmation to the durable operation repository, expose authenticated routes and a bounded worker with persistent leases/fences, and connect per-step dispatch reservation and reconciliation. Then bind fresh authorization, Creative, Planning and Billing checks.
- Activation remains disabled pending durable API/worker wiring, route authorization and audit review, fresh account/connection/dependency checks, and another independent review of the provider safety fixes included here.
- `advertising_account_selections` carries hashes and binding metadata, but its 15-minute expiry, atomic single-use consumption and connection-parent lock protocol must be enforced by the real repository before use.
- The activation amendment is approved and the policy/adapter and durable operation primitives exist, but activation API/worker integration is not complete. Do not treat paused provider acceptance as successful paid delivery or as complete activation support.
- The Meta app credentials, app permissions, redirect allowlist, secure secret store, live account, and version-specific provider budget minima/maximums have not been supplied/verified. Live OAuth, account connection, remote creation and spend were not attempted.

## Provider research used

- Meta official Facebook Login manual flow: https://developers.facebook.com/docs/facebook-login/manually-build-a-login-flow
- Meta official access-token guide: https://developers.facebook.com/docs/facebook-login/guides/access-tokens
- Meta official Marketing API Postman workspace and request collection: https://www.postman.com/meta/facebook-marketing-api/ ; the opened ad request showed `status=PAUSED` and the campaign/ad set/creative/ad hierarchy.
- Meta official minimum-budget reference: https://developers.facebook.com/docs/marketing-api/reference/minimum-budget/ (search-indexed content; direct fetch returned HTTP 429 during this turn).
- Meta official generated Business SDK Campaign model: https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/adobjects/campaign.py .

These sources support the implemented protocol/request boundary only. No live field compatibility, provider limits, credentials, account eligibility or active-delivery capability is claimed by this checkpoint.
