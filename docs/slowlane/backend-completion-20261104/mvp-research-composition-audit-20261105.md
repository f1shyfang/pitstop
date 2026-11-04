# Research composition audit at main91d97a85

Read-only source findings, not implementation or verification acceptance. This remains included MVP-W03 and depends on W01 pilot grant/capacity; commercial billing remains deferred.

The default Intelligence request runtime sets billingReady/privacyReady/analysisReady false and supplies no research Billing port. The default worker getBillingPort and getPrivacyConsumer return null. Research request admission requires both billingReady and a port; it also rejects a reservation with billable=false. Consequently merely adding a free-pilot adapter is insufficient: the domain-facing admission contract must represent actual pilot admission without fabricating a commercial charge or changing provider settlement evidence.

Sources: apps/web/src/modules/intelligence/infrastructure/runtime.ts; infrastructure/worker-runtime.ts; presentation/handlers.ts research POST; application/research.ts; application/research-worker.ts. Existing provider adapters Meta Ad Library/Tavily are present, but customer_analysis/trends readiness is permanently false. The worker has explicit unknown-result, settlement and invalidation handling; test overrides are not default composition.

The finite next planning unit must reconcile the approved20 research-operation policy with real admission, dispatch/unknown/terminal evidence, revoked-grant reconciliation, provider readiness and durable privacy invalidation consumers. Reproduce actual default-route unavailability before changing it. Verify owner/membership and tenant isolation, durable exact replay/different-intent conflict, bounded exhaustion/concurrency, failures before/after dispatch, same-transaction terminal effects, and actual consumer acknowledgment. Only source-authorized interfaces and existing manifest actions belong here; do not revive commercial purchases or declare provider integration verified from injected test ports.

This audit adds no requirement, reserves no migration and authorizes no live provider call. Detailed plan/review and independent verification remain pending after higher-priority active enrollment and competitor lifecycle increments.
