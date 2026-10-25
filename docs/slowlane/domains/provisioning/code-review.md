# Provisioning implementation evidence

## Review state

The independent plan review closed with PASS and no plan blockers. The verified source plan was commit `efdf2bbd35ca0492aac831baf6a068bacc51d472`; the reviewed plan blob was `dd3dd64137075c6e41b4922de65b48673d40273e`; the closure disposition was `cf186bf2dd594632cd77f95f96bc239ead3e41db`. The plan review happened after implementation began and is recorded as an after-start review.

The prior backend code review passed checkpoint `95ce0ad639cde2d9155ed5861c7e51f919cb8e19` with manifest `76b648fdcf630b098e6346e706a834037c79bdd9a123396c8dd679ec0ca5a02a`. The current supplied-`AppTx` verifier received a fresh scoped review with no remaining verifier blockers. Current manifest: `ec961288f0667181103ad9e55dcf41def5a7e4b0e1832ea70a1ce3ab13f44e32`; verifier code digest: `acd0040a896d5be19edba4b54252b6bcd06f53e14df19e628fc3691900aa59e1`. Billing reserve and capture contract integration remain open; capture stays disabled.

## Current verification

- Web Vitest excluding the PostgreSQL integration file: 33 passed.
- PGlite repository integration: 1 passed; two opt-in native PostgreSQL cases skipped because `TEST_DATABASE_URL` is not configured here.
- TypeScript: `pnpm --filter @repo/web exec tsc --noEmit --pretty false` exited 0 against test-only materialization of current Billing source.
- Biome formatting/check completed. Existing `noExplicitAny` warnings remain in the PostgreSQL integration fixture.

An attempted full-suite run with PGlite included had one worker exit while other tests were running; 9 files and 33 tests had passed before that worker error. The PGlite file and the other 9 files pass in separate invocations. Root separately reported 3/3 native PostgreSQL 18.6 cases at the earlier `95ce0ad...` checkpoint. That older native result predates the current changes and does not cover the newly added local-stock or cancellation-versus-submit cases.

## Billing integration boundary

Provisioning calls the actual Billing purchase actions for lookup, cancellation, and refund. Before each effect, it obtains a fresh `provisioning.jobs.run` service workspace context through Identity's current-owner fence; Billing calls happen after that fence transaction commits.

The verifier is exported as `verifyProvisioningDeliveryOnAppTx(tx: AppTx, input)` and aliased as `verifyProvisioningDelivery`. Its input is `{ operationId, workspaceId, orderId, initiatorUserId, supplierEvidenceId, amountMinor, currency, authorizationRef, paymentVersion }`. It locks and checks the current authorized payment binding and version, authenticated processed supplier event and monotonic source version, matching supplier operation, immutable quote amount/currency/platform/supplier, delivered unit, workspace, initiator, and fulfilled order. For locally reserved units it uses the reservation's release evidence to bind delivery while preserving the original inventory ingestion reference. PGlite tests cover valid indicative and local deliveries, foreign order/workspace/initiator/evidence, amount/currency/authorization mismatches, stale version, unauthenticated, unprocessed or quarantined events, quarantined units, paid/revoked orders, expired authorization, and superseding source versions.

Capture remains fail-closed. Billing's current `PurchasePaymentTx` verifier callback does not expose the shared `AppTx`; Provisioning does not open a second pooled connection. Billing must pass the active typed `AppTx` to the verifier (for example, as `appTx: AppTx`) before enabling capture. New order creation also remains fail-closed: Billing's current `reservePurchase` inserts its intent and provider outbox in a separate repository transaction, not the same `AppTx` as the Provisioning order and outbox. The adapter therefore reports `supportsAtomicAuthorization: false`. Pending and ambiguous Billing states remain `unknown`, never authorization.

## Operational gaps

- No supplier or Stripe credentials were used, and no purchase, refund, social delivery, or production database effect was performed.
- Native tests for concurrent local-stock reservation and cancellation-versus-submit are present but were not run at this latest tree. Run with an isolated local `TEST_DATABASE_URL`.
- Billing migration/composition, same-`AppTx` reserve, and same-`AppTx` capture verifier wiring remain integration blockers. Full bound Billing/Identity route tests remain pending.
- Identity owns final `WorkspaceProvider` layout/schema integration. Provisioning does not replace or duplicate Identity authentication.
