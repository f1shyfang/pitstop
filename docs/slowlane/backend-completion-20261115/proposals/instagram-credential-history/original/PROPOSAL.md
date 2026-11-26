# External proposal: Facebook Login Instagram credential variant v1

2026-11-16. External experiment only; no main-tree/schema/journal changes, live provider effects, new requested scopes, pricing or default Instagram publication/Metrics activation. This implements the credential prerequisite slice of the existing `instagram-positive-public-plan-20261116.md`, not the full V3 publication contract.

## Verified current paths

Publishing's real default OAuth service exchanges a Facebook **User** token, verifies `/me/permissions`, discovers Page tokens/professional subjects, stores candidate credentials in the actual private vault, and copies the selected credential to the real account-bound vault row. It currently discards the original User token, PageID and tasks. Both current authorization paths request exactly `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`.

The generic credential seam returns `payload.accessToken`; that remains the **Page** token. Default Performance has concrete YouTube Analytics and Meta Ads adapters; Instagram remains `contract_pending`. This proposal preserves the generic Page-token seam without claiming an existing default Instagram Metrics product. The separate Meta Ads OAuth/credential path remains unchanged.

## Closed codec and precise external diffs

The external `proposal.patch` contains four modified paths and four new TypeScript paths:

- `application/credential-payload.ts`: separates the four legacy fields from the optional strictly versioned Instagram variant.
- `infrastructure/instagram-credential-codec.ts`: strict `instagram_facebook_login_v1` fields; unknown variants/fields, malformed IDs/tasks/expiry and non-Instagram binding rejected. Four-field legacy data remains four-field data, with no User upgrade. The encryption envelope/AAD/payload_version1 and registered SQL remain unchanged.
- `infrastructure/secrets.ts`: uses that codec; existing size/encryption/binding/revision controls remain.
- `application/ports.ts`: candidate credential type preserves the closed variant through the existing genuine producer.
- `infrastructure/oauth-protocols.ts`: actual codeexchange captured in a private per-instance object registry; discovery rejects supplied/cloned/mutated credentials and app/version changes. It reads User-token `/me?fields=id`, actual granted `/me/permissions`, and `me/accounts` with actual `id,tasks` plus Page token/professional subject. No new OAuth requested scope is added. It retains actual grants, including ads permissions only when genuinely returned.
- `infrastructure/credential-vault.ts`: generic consumers receive only the four legacy fields, even when encrypted storage contains the new variant. Generic store/replace rejects enriched writes; only the private OAuth producer preserves full variant data. This prevents Metrics service access to nested User material. Key rotation still uses the underlying full private payload.
- `infrastructure/instagram-publication-credential.ts`: current-owner metadata projection returns no tokens. The proposed worker User callback requires genuine `publishing.jobs.run`, actual current Identity context and exact original persisted **V3** operation/current phase/claimed job/fence/snapshot/account binding; then current vault revision/ciphertext fingerprint/subject/app/version/grants/tasks/expiry are rechecked on the same supplied AppTx. No fresh deadline is created; the future caller must supply its existing budgeted transaction.
- `infrastructure/instagram-credential.proposal.test.ts`: boundary/legacy regression cases.

The encrypted variant retains `userAccessToken`, actual app-scoped `facebookUserId`, User expiry, actual PageID/tasks, professionalAccountID, actual configured OAuth appID, requested Graph version and observation instant. Outer `accessToken` remains Page token; outer `scopes` remain the actual granted set. `observedAt` records OAuth observation, not perpetual current provider authority.

## Authority boundary and remaining V3 integration

Canonical25 cannot produce V3 review/operation/phase authority. Accordingly, this packet does **not** positive-test a publication User-token reader by borrowing generic Actor/member or Metrics authority. Current native proof is retention/refresh, generic Page projection, token-free owner metadata and User-reader **denial**. The new worker predicate is a reviewable prerequisite prototype, not a complete/activated V3 admission factory.

The future V3 packet must internally mint a distinct bounded readonly **review** capability from genuine actor/member/account/credential revisions/fingerprint and permanent review identity. Only fixed provider GET operations may use its retained User token; callers receive safe facts rather than a raw token callback. It creates no posting hold/content authority. Original worker dispatch separately needs the real V3 admission/reservation/phase and post-COMMIT budget gates. This review-capability producer does not exist under25 and is not fabricated here.

Conditional Page-role authority remains fail-closed: the primary create reference additionally requires `ads_management` **or** `ads_read` for a Business-Manager-assigned role. `/me/accounts.tasks` does not prove “not via BM.” The prototype accepts the conservative retained-credential subset only when an actual preexisting ads permission is present; it never requests another scope. Actual app feature/use/retention approval, supported effective API-version contract, fresh review provider permission/task evidence, provider quota and public evidence remain independent V3 admission prerequisites. A configured appID/version or codec value grants none of them. `graphVersion` binds the requested version; it is not proof of an unsupported version's effective behavior.

## Evidence and compatibility

- Portable external overlay:18 new boundary tests plus10 unchanged existing secret/PGlite controls =28 passed,0 skipped.
- Whole-web custom compiler host substitutes only external proposed files:0 TypeScript diagnostics. Main files are not overwritten.
- Actual registered25 owned namespace:2 new native cases passed;18 unchanged original OAuth callbacks deliberately filtered. Real Identity/Billing/OAuth/vault/selection/refresh paths retained the same account UUID and one allocation generation/used slot. Actual Page/User tasks/IDs/grants came only from controlled readonly HTTP responses.
- A genuine `performance.jobs.run` private readonly vault read returned exactly the four legacy fields and the Page token; no nested User token. A genuine Publishing service workspace without actual V3 job/phase could not invoke the User callback.
- Missing User identity/Page tasks created no account; the actual existing callback kept `exchange_unknown` and the original held slot. An initial external expectation of held0 was incorrect and corrected without changing production/error accounting. No blind release, resend or content request was introduced.
- The first portable resolver attempt loaded main OAuth/secrets instead of patched copies; its10 failures are retained as a setup diagnostic, not a full baseline claim. Final overlay resolution and source hashes are explicit.

All HTTP is deny-by-default and explicitly controlled. Native artifacts use the verified PG17 allocation/mutex and assert namespace cleanup. Original V1/Meta/YT test sources and main production sources remain unchanged; this packet does not claim rerunning those full native suites or Instagram/live/browser acceptance. Payments, supplier purchasing, advanced Identity and LinkedIn outbound deferrals are unchanged.
