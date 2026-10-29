# Billing consumer transaction contracts

Creative, Research, Planning Relay, and analytics consumers use the caller's Identity workspace transaction. Helpers in `apps/web/src/modules/billing/application/consumer-contracts.ts` accept that transaction, the configured billing authorization port, and authenticated workspace context; they do not open a database connection or nested transaction. Authorization applies the current membership, ownership, link, transfer, and removal fence in the same transaction.

## Configured action quotes

`issueConfiguredActionQuoteInTransaction(tx, authorization, context, input)` accepts only the shipped server registry: `creative.static`, `creative.video`, `intelligence.research`, and `planning.relay`. Browser input cannot register an action or price; adding another action requires a code-owned registry update. The current approved snapshot schema is:

```json
{
  "features": { "research": true },
  "pricedActions": {
    "intelligence.research": {
      "feature": "research",
      "units": "positive decimal integer",
      "inputSchema": {
        "type": "object",
        "properties": {
          "provider": { "type": "string", "minLength": 1, "maxLength": 80 }
        },
        "required": ["provider"],
        "additionalProperties": false
      },
      "outputPolicy": { "mode": "fixed", "outputCount": 1 }
    }
  }
}
```

Creative's legacy `generationActions` map remains readable during migration with `{feature, units}` entries. New prices use `pricedActions`. The issuer requires an active billing account without financial hold, a verified active or cancel-at-period-end subscription inside its paid period, and an approved/enabled immutable catalog version. Price units must be a positive bounded decimal string. If an entry names a feature, that feature must be explicitly true. Missing or malformed mappings return `CONFIGURATION_UNAVAILABLE`; a configured false feature returns `ENTITLEMENT_DENIED`. No input field, browser amount, or test fixture sets the price. There is no generic input-based pricing rule.

Each mapped action requires an approved safe input schema (`type: object`, named properties, required keys, and `additionalProperties: false`) plus `outputPolicy: {mode: "fixed", outputCount: 1}`. The validator supports only bounded strings, bounded exact integers, booleans, and string enums; unknown schemas fail unavailable. Unlisted request fields such as `variants`, `quantity`, duration, or output count are rejected unless specifically modeled, and output count remains the approved fixed one. This prevents a flat quote from silently authorizing additional output.

Inputs are plain JSON objects with sorted keys, exact safe integers, at most 32 nested levels, and a 32 KiB normalized UTF-8 limit. SHA-256 is computed over this canonical JSON string. The returned `canonicalPayload` is the exact value the existing reservation API hashes. Quote rows bind the originating account and funding link as well as workspace, actor, action, input hash, catalog version, units, and five-minute expiry. Issuing a quote does not reserve, debit, or dispatch. Reservation rechecks immutable funding scope, hash, expiry, catalog version and entitlement before allocating credits.

`issueGenerationQuoteInTransaction()` is the Creative compatibility wrapper over the configured quote issuer.

## Intelligence Research billing port

`createResearchUsageBillingPort()` matches the Research consumer's transaction-aware port: `reserve(tx, {jobId,workspaceId,actorId,provider,purpose}) -> {reservationId,billable}`, `capture(tx,reservationId,usageReference) -> void`, `release(tx,reservationId,'verified_not_dispatched') -> void`, and `reconcile(tx,reservationId) -> 'settled'|'release_safe'|'unknown'`. `purpose` is the Research union `competitor_ads | customer_sources | trend_sources | customer_analysis | trends`. Its trusted context resolver derives current authorized workspace context from Identity in the supplied transaction; the adapter verifies actor/workspace equality. Its injected reserve writer must reserve `intelligence.research` using the approved quote's units, quote ID, canonical payload, and job ID as the idempotency key in that same transaction.

Research quote intent includes job ID, workspace, actor, provider, and purpose. Exact same-job retries return the previously bound operation before reading current catalog pricing; a changed provider, purpose, actor, or workspace conflicts. A changed intent requires a new job ID. Capture and release first ask the injected trusted settlement port to resolve persisted evidence. Only typed `VerifiedResearchUsageEvidence` (reservation, operation, job, workspace, actor, provider, purpose, usage reference, evidence ID, authority, outcome, and opaque verifier proof) reaches capture. A caller-supplied reference string alone is not proof. A verified `zero_capture` outcome is passed to settlement as zero use; `ambiguous` requests reconciliation. Release requires typed `VerifiedResearchNonDispatchEvidence` and the exact `verified_not_dispatched` outcome. Research metering does not require Performance consent or performance attribution. No configured research rate means unavailable.

## Reservation lookup

`lookupGenerationReservationInTransaction(tx, membershipAuthorization, context, operationId)` uses a membership-only fence and restricts lookup to the original workspace and generation action. It does not require the current funding link, so a still-authorized member can read the original workspace operation after unlink; it never allows a new reservation from a closed funding link. A nonmatching or unknown operation returns `null`; it reveals no other workspace or account details. The projection contains operation ID, action, normalized state, units, evidence version, reconciliation reason, and timestamps for correlation with Creative's durable job record.

## Analytics entitlement

`resolveAnalyticsEntitlementInTransaction(tx, authorization, context)` returns `allowed`, `denied`, or `unavailable`. It requires current paid state and approved catalog, and reads only the explicit boolean `features.analytics`. A missing mapping remains unavailable. `policyVersion` combines immutable catalog version and effective paid interval (`catalog-version@period-start/period-end`); `effectiveAt` is the verified paid-period end. No analytics cap or default entitlement is inferred.

## Verification coverage

The PGlite contract test applies the real migration, verifies persisted quote/funding-scope fields and expiry, tests fixed-output schema rejection plus configured Research and Planning price lookup, verifies same-job Research quote reuse after rate change and transaction forwarding, proves original-workspace lookup after unlink and foreign-workspace denial, and checks analytics policy versioning and missing-mapping behavior. The Research writer and settlement verifier are injected test doubles here; this suite verifies quote binding and port routing, not production credit-lot conservation or terminal provider evidence. Production integration must bind the same-transaction ledger writer and persisted-evidence verifier. It seeds isolated test data only; production has no sample prices or accounts.
