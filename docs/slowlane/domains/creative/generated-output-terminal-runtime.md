# Generated output terminal runtime

This follow-up to PR #64 composes job-bound Pilot byte reservations with the original commercial credit operation. It adds no credit ledger or production price. Verification results are recorded in [the settlement plan](../brand/terminal-settlement-plan-2026-11-05.md). Production deployment and live provider acceptance remain separate.

## Admission and settlement

Member approval locks Identity workspace, Pilot grant/shared usage, Billing account/operation, then Creative job and allocation on one AppTx. Approval reserves one generated object: 10 MiB for image/persona base, 50 MiB for video. These bytes share the existing 1 GiB Pilot meter with uploads. The default production composition exposes only the pinned first-reference image path; a structural video quota contract does not enable video generation.

Each claim increments a monotonic fence. New effects require the current random lease token, unexpired database-clock lease and exact fence. Append-only receipts bind original actor, workspace, job, canonical input hash, provider client reference, immutable model version and causal source receipts. An internal authenticated annotation is accepted only after the configured adapter validates its authenticated response, prediction identity, version and status. Browser JSON cannot provide terminal evidence.

The runner persists a dispatch intent before provider submission and a unique immutable PUT intent before storage writes. Generation uses an owned S3 SDK client with one attempt per persisted write identity. A confirmed PUT requires both a provider request receipt and a physical immutable VersionId. Replacement writes, capture and release stop while any PUT outcome is unresolved. A fresh claim can reconcile durable earlier receipts; it cannot use an expired claim to append new effects.

The verified manifest is saved while generated capacity remains held. The coordinator then reloads the causal aggregate and, on one AppTx, captures measured bytes, frees unused held bytes, captures the original credit operation and publishes the exact generated media/variant projection. Deferred database guards reject ready generated media without both settled ledgers and the matching immutable manifest. No provider or storage calls run while these settlement locks are held.

Release requires a durable dispatch-exclusion receipt or an authenticated terminal prediction with no possible surviving output writes. Successful but unusable artifacts require an explicit rejection decision bound to the authenticated observation. That decision excludes later writes and cannot bypass unresolved PUTs or exact-version deletion of confirmed objects. A timeout, failed job, empty intent map or storage 404 is insufficient proof. Later confirmed deletion of used generated storage releases bytes while preserving captured credits.

Existing-effect settlement uses the genuine `creative.jobs.run` capability and original persisted authority after membership revocation. New dispatch and private reference reads still require current membership. The separate upload recovery path rejects the `generated` ledger family rather than treating it as a legacy or Pilot upload.

## Configuration and acceptance boundaries

The default path additionally requires the existing Replicate token, Brand-reference opt-in and manual uncertainty-reconciliation opt-in, configured private storage and decoder, generated S3 version support and runner capability. Unsupported formats remain unavailable. R2 source reads and upload behavior are unchanged; generated R2 writes are unavailable because this adapter requires physical immutable versions. This change does not provision a bucket, enable versioning, install credentials or deploy a runner.

Unknown submission/PUT outcomes retain their original commitments. The runner does not automatically resubmit a potentially completed side effect. This slice supplies fenced receipt and settlement infrastructure, not an administrative reconciliation UI or blanket permission to manufacture receipts. Operators must have the existing approved uncertainty procedure before enabling the provider gate.

The local credential search found development Clerk configuration, no configured Replicate token, and production-only storage/decoder settings. Production secrets were not retrieved. Controlled provider HTTP, S3 SDK transport and decoder fixtures establish adapter/database behavior only. They do not prove paid model output quality or live storage/decoder acceptance.

## Deployment order

1. Pause Creative generation dispatch and recovery workers for the maintenance window. Keep generation capability gates disabled. Confirm old workers and their external writes have stopped; retain any unresolved operation commitments. Check existing lease-token/expiry pairs before applying the new constraint.
2. Apply the canonical migration through the normal approved deployment process, then deploy the matching application and workers before resuming them. The new claim-fence trigger rejects old code that rotates a lease token without incrementing the fence. New code also requires the receipt schema; mixed old/new workers are unsupported.
3. Verify migrations, current claims and original-ledger conservation before enabling the bounded model. Supply approved development/live provider evidence and commercial pricing separately. No environment flag alone establishes acceptance.
4. If deployment fails, keep workers paused and repair forward. Do not roll back only the application to pre-fence worker code, remove immutable receipts, or reverse settled credit entries. This branch does not run these production steps.
