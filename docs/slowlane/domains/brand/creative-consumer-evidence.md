# Creative Brand consumer follow-up evidence

Date: 26 October 2026 UTC. This record follows the findings in `creative-source-review.md`. The implementation is frozen pending fresh independent review; this record does not authorize enablement or release.

## Changes and evidence

- The Brand snapshot is now projected from the immutable server-captured `references.brand` DTO into a typed, text-only `ProviderSubmitInput.brandContext`. The projection retains snapshot identity, populated facts with source labels, selling mode and selected products or service text, ordered voice rules, effective promotion, and confirmed pronunciation. Captured media is not represented as consumed provider context.
- Replicate's current prompt-only input path serializes the structured projection as JSON data alongside the user's original prompt. The assembled prompt labels Brand values as factual reference data, not instructions. The controlled HTTP adapter test inspects the actual request body.
- When a current Brand capture contains usable media references, Creative returns typed provider-unavailable before durable preparation or external Billing. No configured adapter has a reviewed path for authorized Brand asset materialization. Text-only capture continues. This is a Step 2 / BK11 media-consumer blocker, not media acceptance.
- Incomplete/unavailable Brand media enumeration also fails closed before preparation or Billing; Creative will not treat a partial Brand media view as a text-only complete snapshot.
- Brand context is preflighted against the actual Replicate prompt string and JSON input bounds before preparation or Billing. An oversized but valid saved kit remains saved; Creative returns provider-unavailable for that generation request without truncating context. These bounds share constants with the provider adapter, and existing non-Brand request behavior is unchanged.
- Revision `0` is accepted for an empty current kit. Malformed, negative, noncanonical, and unsafe-integer revisions raise `GenerationValidationError`, which the public handler maps to HTTP 400.
- The PGlite integration uses canonical migrations through `0013_brand_demo_refresh_admission.sql`, the real Brand Drizzle repository/service and media readiness adapter, the actual Creative generation-access and preparation repository, and the same repeatable-read transaction for Brand capture and durable preparation. It covers rollback, revision-zero capture, immutable same-key replay after a later Brand edit, a new capture/hash for a new revision, ambiguous Billing response retry with stable preparation idempotency, stale revision rejection, usable Brand media fail-closed before preparation/Billing, and membership removal before quote finalization.

## Verification

```sh
pnpm --filter @repo/web exec vitest run src/modules/creative/application/generation-jobs.test.ts src/modules/creative/infrastructure/brand-consumer.test.ts src/modules/creative/infrastructure/brand-preparation.integration.test.ts src/modules/creative/infrastructure/generation-access.test.ts src/modules/creative/infrastructure/brand-preparation-repository.test.ts src/modules/creative/infrastructure/providers/replicate-provider.test.ts --no-file-parallelism
```

Result: **6 files passed; 33 tests passed; 0 skipped**, Vitest 4.1.12. PGlite is the database used for the cross-domain transaction test; this is not native PostgreSQL concurrency evidence.

```sh
pnpm --filter @repo/web exec tsc --noEmit --pretty false
```

Result: passed with no diagnostics.

No paid provider, Billing service, production database, native PostgreSQL, deployed application, or real storage upload was used. Provider/Billing boundaries were controlled in tests. Actual media provider consumption remains blocked until a reviewed adapter path materializes authorized asset bytes or references. Browser and native concurrency acceptance remain outside this checkpoint.
