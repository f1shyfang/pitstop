# Brand OpenAI and R2 verification — 5 November 2026

Follow-up in draft PR #101, reconciled with main `c469d5dc` (merge `8eecfc1a`). Luna high workers implemented the OpenAI, R2 and decoder slices; independent Sol 6.1 medium reviews cover source and retained live evidence. The configured Creative runtime uses OpenAI and Cloudflare R2. Historical adapters remain for compatibility tests and existing records.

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

The real PostgreSQL 18 terminal suite passed 14/14 tests, including a new regression reproduced against the prior code: first dispatch incorrectly stored the legacy provider identity. Dispatch now persists the actual provider id and rejects a conflicting existing binding. The temporary cluster was stopped and its owned data directory removed.

The Creative regression suite passed 473 tests across 58 files (74 tests in eight opt-in files skipped). Native database acceptance above was run separately rather than inferred from those skips. TypeScript passed. Five redacted readiness tests and the focused OpenAI/R2/private-read/materializer tests passed. Test logs are retained under `/tmp/brand-provider-unblock-20261105/`.

## Decoder and remaining acceptance

Decoder verification is in progress; no decoder success is claimed by this report yet. Three bounded snapshot builds failed fetching signed Ubuntu dependencies and were stopped. Diagnostics isolated an encoded-plus HTTPS fetch problem in the sandbox. A reviewed staging helper must verify package bytes against signed APT SHA-256 metadata before an exact `--no-download` install; dependency or security gates must not be bypassed to obtain a green result.

The [earlier two-member browser proof](2026-11-05-brand-invitations-provider-readiness.md) remains the invitation/revocation evidence. This follow-up's standalone image and storage tests do not prove a complete browser-to-provider-to-billing journey, actual invitation email delivery, pronunciation audio, video or production readiness. The uncertainty-reconciliation gate remains subject to an approved operator procedure. No merge, production deployment, production migration or feature activation was performed.
