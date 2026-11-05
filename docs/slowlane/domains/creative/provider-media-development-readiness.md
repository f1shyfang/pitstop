# Creative provider and media development readiness

The configured Creative path uses OpenAI for Brand-reference images and Cloudflare R2 for private media. AWS services and Replicate are not part of the project runtime. Historical adapters remain only for compatibility tests and records.

## Redacted preflight

From `apps/web`:

```sh
doppler run --project slowlane --config dev_personal -- node scripts/creative-provider-readiness.mjs
```

The command prints configuration presence only and makes no provider or database calls. It never prints configured values. Existing shell/Doppler values take precedence over ignored local environment files. A green result does not establish authentication, storage concurrency guarantees, decoder attestation, quota wiring or live acceptance.

## Configuration

- `OPENAI_API_KEY`: reuse of the existing development key is authorized. The [OpenAI contract](../../openai-creative-image-provider.md) pins the image tool snapshot and limits the first release to one square image. Video and persona training remain unavailable. `CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION=enabled` is an application gate, not evidence that unknown submissions can safely be repeated. Keep it off until the reviewed operator reconciliation requirements are met.
- `CREATIVE_MEDIA_STORAGE_PROVIDER=r2` (the default), `CREATIVE_MEDIA_R2_ACCOUNT_ID`, `CREATIVE_MEDIA_R2_BUCKET`, `CREATIVE_MEDIA_R2_ACCESS_KEY_ID`, and `CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY`: use a dedicated development bucket and bucket-scoped credentials. AWS environment variables cannot configure this composition. Keep credentials in Doppler rather than shell arguments, source, evidence or chat.
- `CREATIVE_MEDIA_SESSION_SECRET`: at least 32 bytes, used to authenticate scoped generated-object identities. R2 does not have physical object versions. The adapter instead uses atomic create-only PUTs at unique attempt keys, one SDK attempt, durable acknowledgements and signed identities binding the original scope and exact bytes. Unknown writes retain their holds. Cleanup requires a proven quiescent acknowledged write and exact identity verification; a 404 cannot establish that a delayed PUT failed.
- Decoder: either the isolated Linux `bwrap` path with its configured executable paths, or `CREATIVE_MEDIA_DECODER_PROVIDER=sandbox` with a reviewed clean `CREATIVE_MEDIA_DECODER_SNAPSHOT_ID` and genuine host Vercel authorization. The snapshot must contain the pinned decoder artifacts and no input media or application secrets. See [decoder provisioning and verification](disposable-media-decoder.md).

The application also needs its Creative worker capability, original Billing operation and shared Pilot quota composition. Presence checks do not prove these. Development configuration and synthetic adapter checks do not authorize production feature activation.

## Verification commands

The standalone OpenAI smoke exercises exactly one bounded synthetic reference edit. It persists its operation before submission and supports GET-only recovery of the same response; it never retries an ambiguous create. See the OpenAI contract for the invocation and its opt-in. A live image call incurs a provider charge.

The standalone R2 smoke performs one scoped test-object lifecycle, including authenticated reads and exact cleanup. Only run it with explicitly approved development credentials or an approved test namespace. Its private recovery signer is separate from retained evidence and is removed only after confirmed cleanup. An unknown PUT requires reconciliation rather than an absence-based retry or deletion.

The decoder CLI smoke uses fresh deny-all clones and clearly distinguishes local CLI authorization from the application's host OIDC path. Never substitute a production snapshot or claim full browser acceptance from this standalone check.

## Configuration-source audit

The `slowlane/dev_personal` Doppler config has the existing OpenAI key. Creative R2 and decoder development settings were absent when checked on 5 November 2026. Production R2 credentials were not copied into development. The prior AWS and Replicate sign-in attempts were canceled under the project's provider constraint. The exposed Doppler CLI credential was rolled; the replacement works and the previous credential is rejected.

A clean development decoder snapshot was subsequently provisioned and verified. The [current verification report](../../../verification/2026-11-05-brand-openai-r2-verification.md) records its identity, actual OpenAI/R2/decoder results, latest-base browser proof and remaining activation boundaries. Provider response, decoded bytes, storage lifecycle, application settlement and browser persistence remain separate checks.
