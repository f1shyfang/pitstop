# W03 retry, age and local completion increment

This finite increment completes the next part of the already approved outbox workflow. Authority: feature-planning/intelligence/implementation-plan.md Slice4 and technical-spec.md retention/consumer paragraphs105–107. It follows default delivery in PR125 and precedes terminal-query24h cleanup. No new requirements or sharing policy are added.

Acceptance:

1. Select only due supported Planning events before the bounded limit; at most ten real delivery attempts per invocation. Preserve current Pilot/legacy job and deadline budgets.
2. After a failed owning receipt/ACK transaction rolls back, retain the original pending event and schedule durable exponential retries5s,10s,… capped1h. Bound the exponent before calculation. Exact due boundaries and restart behavior are verified against the database clock; no fake ACK or receipt.
3. Unsupported and delayed events cannot starve due supported work. Counts distinguish all pending from due Planning work. Failed or old events remain durable; no age-based dropping.
4. Report all-pending overdue count at24h and oldest age, with a content-free operational warning. Local warning emission is not proof of external alert delivery.
5. Actual redaction returns localComplete:true only after local scrub, with current pending destinations for the affected source graph. Idempotent replay recomputes current downstream status without another scrub/generation mutation or cached ACK assertion.
6. Native cases cover rollback, replay, removed-owner cleanup, tenant/source boundaries and preservation of original unknown financial commitments. New-sharing readiness remains unavailable.
7. Additive0046 must preserve populated32-prefix events, owning receipts, unrelated rows and prior ledger entries; fresh/repeat canonical CLI, current native parity, all33 historical prefixes and guarded generation must pass. Preserve all75 prior SQL/snapshot files and32 prior journal entries.

Observed pre-change RED: actual mounted DELETE lacks completion fields; owning ACK fault retries immediately on reconstructed invocation; eleven genuine correction events are delivered in one maxOutbox25 call. Raw evidence: w03-retry-native-red.log. Root allocates0046_intelligence_invalidation_retry.sql with only next_attempt_at/defaultnow and a partial pending Planning due index. The real guarded generator produces snapshot0032; no historical migration edits.

Ownership: runtime/repository/handlers and portable tests B; new native tests and approved fixture adaptations C; migration/model/history/parity/docs root; independent review A. No production effects, external alert subscription, recurring automation, provider calls or new UI. Commercial payments, supplier purchasing and advanced Identity remain deferred. Whole W03 and112-obligation acceptance remain open.
