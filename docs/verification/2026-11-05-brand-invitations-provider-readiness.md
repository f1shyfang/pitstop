# Brand invitations and provider readiness — 5 November 2026

> Historical browser/readiness report. The provider choice and live acceptance status below are superseded by the [OpenAI/R2 follow-up](2026-11-05-brand-openai-r2-verification.md). The original multi-member browser evidence remains scoped to that run.

Follow-up to merged PR #95, based on main `3c73281c`. Luna high workers implemented the provider-readiness and invitation/browser slices. Independent Sol medium reviews passed the provider tooling, application changes, and final browser harness/evidence.

## Changes

The Members settings entry now opens the existing workspace member controls. The invitation acceptance page mounts the existing fragment-token client instead of the pilot-unavailable notice. Only that page is public; its acceptance API still requires Clerk authentication. Token stripping, verified-recipient checks, workspace authorization and mutation guards remain in the existing production implementations.

The isolated launcher supports `VERIFY_MULTI_MEMBER=1`. Its signing key lives only in mode-0600 disposable scratch storage. A manifest-attested helper runs the production invitation delivery lease/reconciliation logic, replacing only the external email adapter with an in-memory link capture. No Clerk invitation API or email delivery is claimed. Membership is created by the recipient's normal acceptance UI, not by SQL, a fixture or an API setup call.

`creative:readiness` reports missing provider configuration without printing values or making network calls. See [development setup](../slowlane/domains/creative/provider-media-development-readiness.md).

## Verified

- 52 focused invitation, member-settings, Identity client and proxy tests pass. Exact acceptance-page exemption, protected lookalike paths and signed-out acceptance API rejection are covered.
- Five provider-preflight tests pass, including redaction, unsupported R2 generated outputs and sandbox snapshot/authorization checks.
- Next route generation and TypeScript pass. Biome checks all 1,008 web files successfully; existing warnings remain.
- The final isolated PostgreSQL 17 / real Clerk browser run uses two distinct development identities. The owner creates the workspace and Brand through UI, invites the second user, and the second user accepts and reads the shared Brand. The owner removes that member while the member retains an open Brand edit. Clicking Save returns HTTP 404; a fresh profile read also returns 404. Reload settles to “Choose a workspace,” with no Brand fields. The owner's profile remains at revision 1 with the original saved name.
- Both users and both owned Clerk organizations were deleted. The final result records no browser failures. Failed setup/harness attempts are retained separately and are not counted as acceptance.

Final browser evidence: `/tmp/brand-verification-unblock-20261105/multimember-04/`, including result/network JSON, before/after read-only profile snapshots, screenshots, ARIA snapshots and auth cleanup. Its manifest identifies application revision `a836047e` with the current tracked working bytes. The remaining application delta is route/test formatting only. Local test and readiness logs are retained under `/tmp/brand-verification-*-20261105.log`.

## Remaining external acceptance

The actual redacted preflight under Doppler project `slowlane`, config `dev_personal`, exits 1. `dev`, `dev_personal` and `stg` have no development Replicate/media setup. Production variable names include R2/session/decoder and dataset AWS settings, but no Replicate token or Creative S3 bucket. Production values were not retrieved or reused.

Live Replicate generation, versioned S3 media operations/private preview, decoder acceptance and pronunciation audio remain unverified until development configuration exists. A green presence check alone will not establish those behaviors. Live email delivery is also outside this browser proof. No production deployment, migration, feature activation or merge was performed.
