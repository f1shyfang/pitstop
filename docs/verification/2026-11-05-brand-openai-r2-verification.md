# Brand OpenAI and R2 verification — 5 November 2026

Follow-up in draft PR #101, reconciled with main `4bfd8d1c` (merge `5308800d`). Luna high workers implemented the OpenAI, R2 and decoder slices; independent Sol 6.1 medium reviews cover source and retained live evidence. The configured Creative runtime uses OpenAI and Cloudflare R2. Historical adapters remain for compatibility tests and existing records.

## Credential rotation and authorization

The exposed Doppler CLI credential was rolled. The prior token was rejected and the replacement authenticated successfully. No secret values are included in this report or evidence. The user explicitly approved reuse of the existing development OpenAI key and one bounded existing-R2 object lifecycle. The R2 process retrieved only four storage fields from `slowlane/prd`, used an ephemeral test signer and did not load production database or application credentials. No production configuration, existing objects or database records were changed.

## Actual provider and storage results

Exactly one paid OpenAI submit edited a synthetic 128 × 128 reference through the pinned image tool snapshot `gpt-image-2.5-sunburst-2026-09-08`, orchestrated by the account-available `gpt-6-astra` alias. After an initial strict response-shape rejection, GET-only recovery validated the same completed response; there was no second submit. The returned JPEG is 96,606 bytes with a 1024 × 1024 header and SHA-256 `870832f5cd850cccb4d4ad02e49f4d84ca815da1f004a120f349ef67140250c0`. Header inspection alone is not full decode acceptance.

The exact same bytes passed the real R2 adapter's one-object lifecycle: durable create intent, acknowledged create-only PUT, authenticated exact-body read, private presigned read (HTTP 200), exact deletion and confirmed cleanup. The recovery signer was removed after cleanup. The test did not list or modify pre-existing objects. Sol independently checked the receipts, byte hash, permissions and cleanup state.

Retained local evidence is private and machine-local, not a portable credential setup:

- `/tmp/brand-provider-unblock-20261105/doppler-rotation-result.json`
- `/var/folders/hb/92cf0p_53v9738hl37gjw85h0000gn/T/creative-openai-smoke-YO8JOb/evidence.json` and `verified-image.jpg`
- `/tmp/brand-provider-unblock-20261105/r2-live-summary.json`
- `/var/folders/hb/92cf0p_53v9738hl37gjw85h0000gn/T/creative-r2-smoke-L5WRjd/intent.json` (cleaned; recovery signer absent)

## Database and regression verification

The real PostgreSQL 18 terminal suite passed 16/16 tests on the latest main base, including a new regression reproduced against the prior code: first dispatch incorrectly stored the legacy provider identity. Dispatch now persists the actual provider id and rejects a conflicting existing binding. The temporary cluster was stopped and its owned data directory removed.

The full web suite passed 2,002 tests across 284 files using local Node 24.22.2, pnpm and the repository's CI single-worker configuration (319 tests in 44 opt-in files skipped; 11 todo). The earlier parallel local run detected dependency-cache mutation in its pin-verification guard; the guard passed in isolation and in the final serial suite, without weakening its checks. Native database acceptance above was run separately rather than inferred from skips. TypeScript passed again after the latest main merge, and all-web Biome passed with zero errors. Five redacted readiness tests and the focused OpenAI/R2/private-read/materializer tests passed. The subsequent diagnostic/URI-policy helper suite passed all eight cases under the normal Vitest configuration.

Retained logs include `web-tests-ci-node24-final.log`, `native-terminal-latest-main.log` (16-case post-merge run), `typecheck-latest-main.log`, `biome-final.log` and `readiness-final.log` under `/tmp/brand-provider-unblock-20261105/`. The earlier `native-terminal-full.log` is the separate pre-merge 14-case run.

## Actual decoder acceptance

Sol medium independently approved the retained live decoder evidence on source commit `3e24fa9e`. A clean development snapshot, `snap_8V0BHNlTdne6G1BzfrnBtTuZ1Z7E`, was built from `vercel/sandbox/node@sha256:dd20407070335f1605d474df72a4fc6a42d663526d1f915387a06cdbf167c0eb`. Inventory confirms all six exact package pins. Snapshot policy `40bbe509c9fe952345b4b4bf66ef0379b3b8dc3ba2c2a431948901d49a97f008` matches the committed worker and launcher policy. Input storage was empty before snapshot creation; host authorization and application credentials were not installed in the guest.

Two distinct fresh, nonpersistent, one-vCPU clones started with deny-all networking and no ports. The attested worker fully decoded the retained OpenAI JPEG as 1024 × 1024 `image/jpeg`; its SHA-256 matches the OpenAI and R2 evidence above. A second clone rejected corrupt JPEG bytes. Both SDK stop receipts confirm cleanup. The source preparation VM stopped as part of snapshot creation. The clean development snapshot is retained for configuration; no production environment was changed.

Private evidence:

- `/tmp/brand-provider-unblock-20261105/provision-decoder-attempt-6.log`
- `/tmp/brand-provider-unblock-20261105/verify-decoder-clones-2.log`

The snapshot preparation history is retained rather than counted as acceptance. Five failed builds stopped without snapshots. The first three failed HTTPS dependency downloads. The fourth failed generically during staging; later diagnostics identified the URI-policy rejection. The fifth passed verified staging but stopped during installation/setup without enough subphase evidence to name its failing command. Bounded no-install diagnostics isolated rejection at dependency 91 of 228 and confirmed `%7e`. A parallel Luna audit confirmed [APT encodes `~`](https://sources.debian.org/src/apt/3.0.3/apt-pkg/acquire.cc/) and [Debian versions permit it](https://www.debian.org/doc/debian-policy/ch-controlfields.html#version). The narrow fix accepts encoded tilde unchanged while retaining plus-only rewriting, exact signed metadata and SHA-256 checks. URI preflight now validates the full closure before package downloads. A separate read-only base probe showed UID/GID 1001 was free; that hypothesis was rejected and the dedicated identity remained unchanged. Preparation now checks prerequisites early, uses noninteractive installation and records bounded subphase/status diagnostics. The sixth build completed. A native Node JSON default-import correction then allowed the two-clone verifier to run; the rejected import had made no SDK calls.

Failed build logs, the two staging/URI diagnostics and the identity probe are private under `/tmp/brand-provider-unblock-20261105/`. Sol reviewed the source changes and actual cleanup evidence. The final staging regression suite passes 8/8 through the repository's normal Vitest include.

## Latest-base browser verification

The existing multi-member journey passed again on source `3e24fa9e`, latest main base `4bfd8d1c`, with 17 migrations and local Node 24.22.2. The owner and member are distinct real Clerk development users. The owner creates the workspace, Brand and invite through UI; the member accepts through UI and reads the shared Brand. The production delivery lease/reconciliation runs with only external email replaced by in-memory capture. After the owner removes the member, the retained draft save and fresh Brand read return 404, reload shows the empty workspace state, and the owner's complete profile and revision remain unchanged.

Final evidence is `/tmp/brand-verification-unblock-20261105/multimember-retry-Ao6JUp`, including the result, browser/network trace, read-only profile snapshots and cleanup receipts. Both owned Clerk users and organizations were deleted; the isolated app and PostgreSQL instance were cleaned. No workspace membership fixtures or API setup writes substitute for the UI journey. Sol medium independently reviewed the result, network records, owner profiles, ARIA/screenshots and cleanup receipts: PASS.

Earlier attempts are retained and excluded from acceptance: one launch lacked local credentials and cleaned before fixtures; another development Clerk pair returned `Forbidden` creating a fixture organization and cleaned its one owned user plus app/database. The passing retry used the existing primary checkout's different development pair, injected in memory after checking development key shapes, without loading other environment values. This establishes that the earlier Doppler pair was not interchangeable; it does not establish the reason for Clerk's generic 403. The harness emitted two Clerk Testing retry warnings after browser close; the recorded journey and cleanup passed.

## Acceptance boundaries

These checks prove the actual OpenAI artifact, one real R2 lifecycle and full isolated decoding of those exact bytes. Native PostgreSQL tests separately establish settlement and provider identity. A complete browser-to-provider-to-billing journey, actual invitation email delivery, pronunciation audio, video, maximum-size/all-format decoding and production OIDC are outside this proof. The decoder used host-local Vercel CLI authorization directly through the SDK; it did not emulate OIDC. The uncertainty-reconciliation gate remains subject to an approved operator procedure. No PR merge, production deployment, production migration or feature activation was performed.
