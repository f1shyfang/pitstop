# Provisioning implementation evidence

## Review state

The independent plan review closed with PASS and no plan blockers. The verified source plan was commit `efdf2bbd35ca0492aac831baf6a068bacc51d472`; the reviewed plan blob was `dd3dd64137075c6e41b4922de65b48673d40273e`; the closure disposition was `cf186bf2dd594632cd77f95f96bc239ead3e41db`. The plan review happened after implementation began and is recorded as an after-start review.

The prior backend code review passed checkpoint `95ce0ad639cde2d9155ed5861c7e51f919cb8e19` with manifest `76b648fdcf630b098e6346e706a834037c79bdd9a123396c8dd679ec0ca5a02a`. The supplied-`AppTx` verifier passed scoped review with no remaining verifier blockers: manifest `ec961288f0667181103ad9e55dcf41def5a7e4b0e1832ea70a1ce3ab13f44e32`, verifier digest `acd0040a896d5be19edba4b54252b6bcd06f53e14df19e628fc3691900aa59e1`. Since then, Billing's capture integration was wired to this verifier and a real Billing-action PGlite regression was authored. The regression has not yet been run.

## Verification

- Web Vitest excluding the PostgreSQL integration file: 33 passed.
- Earlier PGlite repository integration: 1 passed; two opt-in native PostgreSQL cases skipped because `TEST_DATABASE_URL` was not configured.
- TypeScript: `pnpm --filter @repo/web exec tsc --noEmit --pretty false` exited 0 against test-only materialization of current Billing source.
- Biome check found only existing test-fixture `noExplicitAny` and optional-chain suggestions; import ordering is clean.
- Bound orders route integration, including supplier-unavailable create rejected before repository order writes while the persisted read remains available: 3 tests passed across 2 files. The added create-route case uses the actual Next route wrappers and HTTP handlers with injected/mocked outer Identity and repository ports; it does not claim live Clerk or database coverage.
- An attempted full-suite run with PGlite included had one worker exit while other tests were running; 9 files and 33 tests had passed before that worker error. Split invocations passed. Root separately reported 3/3 native PostgreSQL 18.6 cases at the earlier `95ce0ad...` checkpoint. That result predates the current changes and does not cover local-stock or cancellation-versus-submit cases.

## Billing integration

Provisioning calls actual Billing purchase actions for lookup, cancellation, refund, and verified capture. Before each effect it obtains a fresh `provisioning.jobs.run` service workspace context through Identity's current-owner fence; Billing calls happen after that fence transaction commits.

The verifier is exported as `verifyProvisioningDeliveryOnAppTx(tx: AppTx, input)` and aliased as `verifyProvisioningDelivery`. Its input matches Billing's callback: `{ operationId, workspaceId, orderId, initiatorUserId, supplierEvidenceId }`. It locks and checks the current authorized Billing payment against the persisted Provisioning order's immutable amount, currency, and authorization binding; it also checks the authenticated processed supplier event and monotonic source version, matching supplier operation, immutable quote platform and supplier, delivered unit, workspace, initiator, and fulfilled order. For local reservations it uses the reservation's release evidence to bind delivery while preserving original inventory-ingestion provenance. PGlite tests cover valid indicative and local deliveries, foreign order/workspace/initiator/evidence, amount/currency/authorization mismatches, wrong-supplier unit, unauthenticated, unprocessed or quarantined events, quarantined units, paid/revoked orders, expired authorization, and superseding source versions.

Billing source at `MichaelF/slowlane-billing` commit `57f468c6083d4d399f3aff8139d0c1ece2ade174` exposes `PurchasePaymentTx.appTx?: AppTx`. Its Postgres repository supplies the active transaction to `supplierEvidence.verifyDeliveredOrder` inside `captureVerifiedPurchase`. Provisioning binds the verifier to that exact transaction, so proof reads and locks use the Billing transaction without opening a second pooled connection. The repository integration fixture now includes actual `createPurchasePaymentActions` and the Postgres Billing repository with a deterministic provider and this verifier; this expanded case awaits an exclusive PGlite run.

New order creation remains fail-closed. Billing's `reservePurchase` currently aliases `createPurchaseCheckout`, which records the Billing intent in its own repository transaction and performs provider checkout after commit. It cannot atomically share Provisioning's order, payment authorization, and outbox transaction, so Provisioning reports `supportsAtomicAuthorization: false`. Pending and ambiguous Billing states remain `unknown`, never authorization.

## Operational gaps

- No supplier or Stripe credentials were used, and no purchase, refund, social delivery, or production database effect was performed.
- Native tests for concurrent local-stock reservation and cancellation-versus-submit are present but have not been run at this latest tree. Run against an isolated `TEST_DATABASE_URL`.
- Same-`AppTx` Billing reserve remains an integration blocker. The new actual Billing capture regression and full bound Billing/Identity route tests remain pending execution.
- Identity owns final `WorkspaceProvider` layout/schema integration. Provisioning does not replace or duplicate Identity authentication.
