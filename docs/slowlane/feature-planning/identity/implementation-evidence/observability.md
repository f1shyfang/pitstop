# Identity delivery observability evidence

Date: 2026-11-05 (Australia/Sydney).

This increment is based on account-pagination source pin
`b06fa3c024b524d8c18079034744f70841207bed`. It adds the content-free event
contract, one service-gated aggregate sample at the end of a bounded runner
batch, and the S7 1 KiB request-body limit for the existing internal runner.
It does not claim full R7/R8 acceptance, deployed telemetry, scheduling, or live
provider proof.

## Local evidence

Focused command (expected files named explicitly; no empty-suite pass):

```sh
pnpm --dir apps/web exec vitest run --passWithNoTests=false \
  src/modules/identity/application/delivery-observability.test.ts \
  src/modules/identity/infrastructure/observability.test.ts \
  src/lib/api/validation.test.ts \
  src/app/api/internal/jobs/identity-invitations/run/route.test.ts \
  src/modules/identity/infrastructure/pglite-migrations.test.ts
```

The recorded focused run passed 25 tests across these five files. It exercises
the real migrated PGlite runner path for committed lease recovery, unavailable
provider transitions, no repeated unavailable event, and accepted provider
outcomes. An injected throwing sink did not alter committed outcomes. The
service-only aggregate query reported the queued, expired-started, and unknown
attempt gauges from the database. Unit tests reject forged/wrong/disabled
capabilities before querying and check closed event/code combinations. Adapter
tests include email, bearer, invitation token, signing-key and provider-body
canaries; arbitrary caller fields and sink error text are not forwarded.

The route tests cover bearer scope and denial, exact 1,024-byte JSON acceptance,
declared oversize rejection, and streamed UTF-8 oversize rejection without
calling the runner. `readJson` retains its 16 KiB default for existing callers.

Test-emitted values are synthetic local evidence only. Queue age is computed
from the database sample time and oldest queued attempt; a zero queued count is
reported with age zero. Expired-started and unknown are separate attempt
gauges. Successful recovery can emit one `lease_expired` transition while the
post-recovery expired-started gauge is zero. No real invitation was sent.

## Operational state

- Local structured event sink: available; external backend and alerts: **UNCONFIGURED**.
- Scheduler: **UNCONFIGURED/UNVERIFIED**; no schedule was created.
- Live Clerk delivery and inbox/redirect behavior: **UNVERIFIED**.
- Staging baseline: **not measured**. Synthetic local values are not a staging
  baseline and do not justify sustained queue-age or unknown thresholds.
- Delivery audit and attempts remain the durable source of truth. A process
  failure after commit but before emission can lose an event; there is no
  exactly-once telemetry guarantee.

Runbook and future operator-owned evidence requirements are in
[`docs/identity-foundation-integration.md`](../../../../identity-foundation-integration.md#invitation-delivery-operations).
