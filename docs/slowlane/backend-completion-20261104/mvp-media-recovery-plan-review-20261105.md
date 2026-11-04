# Delta re-review — PASS for bounded product implementation GO

Reviewed the corrected test diff and updated reproduction proposal on 5 November 2026. The fixture now routes Creative listing before the generic Brand matcher. The red test follows upload → ready/unattached → unmount/remount → explicit existing-media browse → selection → exact original ID/version POST → saved-link private-preview affordance after Brand refresh, while retaining one upload call. I independently ran the focused test; it fails at the missing user-visible “Browse existing Creative media” button, as expected. Output: `/tmp/mvp-media-recovery-review-red-20261105.log`.

The corrected proposal addresses eligibility beyond `safeCreativeAsset`, truthful DTO metadata, pagination beyond ineligible pages, retry/cursor retention, scope/request fencing and existing association receipt/revision handling. Contracts inspected in the original review remain applicable. An explicit opened picker is sufficient. **PASS** to start the bounded product repair and its required regression coverage; this is not implementation or provider acceptance. The success portion of the red test remains unexecuted until implementation, and saved-link persistence here is mocked refresh evidence, not a real database/browser reload. Keep the original review below as superseded history and use the corrected red log as reproduction evidence.

---

# Brand ready-media recovery proposal review — 5 November 2026

## Verdict: CHANGES REQUIRED before product implementation GO

The bounded repair direction is sound: expose an explicit existing-ready-media picker in Brand photos/demo, reuse authenticated Creative listing and the existing exact-version Brand association command. No schema, upload/quota rewrite, provider enablement or commercial scope is needed. An explicit user-opened picker is sufficient; automatic fetching on mount is not an acceptance requirement.

The current red test is not yet a meaningful acceptance gate. Fix its fixture and make the failing assertion user observable before starting product changes.

## Required reproduction changes

1. In `brand-media-library.test.tsx`, the generic `path.includes("/media?")` branch precedes and also matches `/creative/media?`. It always returns `{items: [], nextCursor: null}` for the proposed Creative request, making the `{media: [verifiedAsset]}` branch unreachable. Match specific routes first or use exact parsed path matching.
2. Replace the missing-network-request assertion with the actual journey: complete one upload, observe ready/unattached, unmount/remount, enter the existing-media selection flow, select that same ready asset and save Brand associations. Assert the POST contains the original ID and exact string version and that upload count stays one. The pre-fix failure may be the absence of the picker or recovered row; it should not require an automatic request on reload or prescribe fetch timing. Make the mock POST persist a Brand association and return it on the subsequent Brand reload, so the test proves the recovered reference survives reload rather than merely issuing a command.
3. Retain the stated evidence boundary: a mocked component test demonstrates the recoverability UI defect and future regression behavior. It does not prove persisted quota, genuine upload readiness, private access or provider acceptance.

## Actual contracts inspected

Inspected worktree `/Users/mf/dev/fastlane-backend-next-20261104`, HEAD `6825373be35d1f5a26d9c8c2bc45eb0de125787f`, the test diff, reproduction proposal and workflow audit. No product edits, installs or provider calls performed.

- Creative `media-handlers.ts` GET authenticates with `identity.withWorkspaceRead`, derives workspace from the principal, validates context/limit/search, and returns `{media, nextCursor}`. DTO fields are `id`, numeric `version`, `context`, `mimeType`, `bytes`, `mediaType`, `status`, `width`, `height`, `durationMs`, `checksumSha256`. No preview URL or original filename is present. The picker should use truthful metadata/ID labels and must not fabricate file objects/names or persist credentials.
- `media-service.ts:listReady` uses limit+1 and opaque createdAt/id pagination. `postgres-media-repository.ts:listReady` scopes SQL by workspace and `status='ready'`, optionally exact context. Cursor is not bound to filter/workspace in its payload; UI must reset pagination when scope/context changes. Server workspace scoping remains authoritative.
- Brand `brand-media-service.ts:attach` reuses profile revision/mutation receipt flow and calls transaction-bound `withReadyAssociation` with `expectedAssetVersion`; returned assets must match workspace, order, ID, usage and readiness. Existing client `attachSelected` groups usage and stringifies exact versions. Keep that path and its receipt handling.
- `creative/infrastructure/brand-media.ts` requires images JPEG/PNG/WebP <=10 MiB with max dimensions 4096x4096 and <=40 million pixels for image usages; general video MP4/QuickTime <=50 MiB and <=180 seconds; demo <=100 MiB, <=30 seconds and exact `demo_video` context. `past_ad` has MIME-specific policies. Server is final authority.
- Existing `safeCreativeAsset` was written behind local File validation. It alone is insufficient for untrusted listing rows: it accepts arbitrary nonvideo MIME, does not check image dimensions/context, and duration NaN/negative can evade its comparisons. A picker must explicitly validate allowed MIME/usage, finite measured values and image dimensions where required, plus context according to its chosen list. Do not route ready-row recovery through a fake File to satisfy the current SelectedMedia shape.

## Smallest acceptable repair and verification

Use `context=library` for the photos lane and `context=demo_video` for demo recovery. This covers this Brand upload flow's own interrupted uploads; it need not expand to every context Creative could theoretically attach. State that scope truthfully. Separate a recovered ready reference from an uploadable local file in state while sharing existing association command handling.

Before calling implementation complete, cover these bounded cases with controlled tests:

- One recovered row attaches with the original ID/version, zero new begin/upload/finalize calls on recovery, and displays as saved after Brand reload. Ready selection performs no storage/quota mutation; source/API tests or existing server tests support that assertion, while component call count alone is not ledger proof.
- Demo and photos eligibility; incompatible MIME, non-ready status, malformed version/bytes/duration/dimensions excluded or visibly unavailable. Server still rejects stale/archived/foreign/version-changed assets at attachment.
- Pagination with the target on a later page, including an all-ineligible first page. Provide explicit load-more or equivalent bounded navigation; a silent fixed first-N-pages cap can strand the recoverable upload. Reset cursor and selected rows when workspace/actor/generation or lane changes. Avoid duplicates across pages.
- Listing failure has a visible retry; later-page failure retains earlier rows and retries that cursor safely. Empty eligible results have truthful copy. A ready upload that appears only after server recovery can be found by refreshing/retrying the picker.
- Delayed listing and attach responses cannot repopulate a new workspace/actor/generation or closed/reset flow. Use request identity plus current scope checks for requests that overlap within one scope as appropriate.
- Attach conflict/unavailable result retains a safe recoverable selection or offers refresh/reselect without uploading again. Preserve exact receipt/key behavior for ambiguous attach responses and profile revision refresh; do not mint a new mutation key for the same ambiguous command.
- Tenant/private proof belongs to existing authoritative server tests plus focused additions only where uncovered: unauthorized workspace read/attach denial, exact-version private preview after saved reload. Same-workspace other members are not automatically forbidden; honor membership policy rather than inventing creator-only restrictions. Listing carries no signed URL/storage credential; never persist them locally.

Controlled tests can close the bounded UI repair. Actual private storage/decoder/browser, multipart, quota ledger and operational recovery acceptance remain explicitly separate open verification work, as the audit already records. This review does not make those acceptance claims.
