# W03 persisted retry, age and local-completion reporting

Author scope: runtime/application/repository/handlers and directly relevant portable tests only, in research-outbox-retry-reporting-20261211 checkout. Root owns0046 SQL/schema/journal/snapshot/evidence; C owns native execution; A independent review. No commit/push, database/native/provider/browser effects by this author.

## Before/after

Retained portable RED `/tmp/w03-retry-portable-red-20261211.log`:4FAIL11PASS. Actual failure next deadline remained0s rather than5s; age summary absent; caller25 caused25 actual deliveries; successful redaction omitted localComplete/pendingDestinations. C separately retained three actual mounted/default native REDs before releasing the production edit window; their execution is not this author's proof.

Repository selects pending Planning rows due at CURRENT_TIMESTAMP, ordered next_attempt_at/attempts/created_at/id before LIMIT. Actual worker cap is min(request.maxOutbox,10); no new jobs/provider/accounting/sharing activation. Separate failure transaction after actual delivery rollback schedules min(1h,5s*2^oldAttempts); exponent clamped0..10 before power, failure counter saturates intmax, fixed safe error remains content-free. Root0046 adds only persisted next_attempt_at/defaultnow and partial due index; no new receipt authority.

Summary is computed at final normal return, after source/legacy/terminal work, under genuine capability checks. outboxPending counts all pending destinations, including unsupported or delayed work. outboxDue counts due pending Planning only. outboxOverdue counts all pending created at or before CURRENT_TIMESTAMP−24h. outboxOldestPendingAgeSeconds is floored nonnegative seconds for the oldest pending row, null when empty. Pending data is not dropped because of age/attempts. Continuation preserves all-pending semantics and Pilot/legacy continuation; no recursive retry or automation was added.

Default worker emits actual structured console.warn with fixed intelligence.invalidation_pending_overdue name and aggregate pending/overdue/oldest-age values only. This provides a truthful process-log warning, not a claim of remote alert or pager delivery.

Redaction now decorates the actual committed mutation/idempotent replay result with redacted:true, localComplete:true and fresh pendingDestinations in the same owning workspace transaction. Stored receipt metadata is unchanged; pending state is never cached as an ACK. Query includes pending direct evidence events and retained derived insight/opportunity associations, same workspace and sorted distinct destinations. Unsupported destinations remain visible; unrelated/foreign events do not leak. The existing producer currently emits only a direct evidence-redacted event while updating derived rows; conservative association lookup covers retained derived pending events too. Existing expectedVersion receipt metadata is not promoted to a current-version claim or broad CAS repair.

## Verification at intermediate source

Focused four-file portable suite43PASS (`/tmp/w03-retry-portable-graph-20261211.log`), including actual repository SQL backoff5s/10s/2560s/3600s/high-attempt cap, due selection, exact24h age boundary, derived pending graph/foreign isolation, default ten-delivery cap, fixed aggregate warning, and idempotent redaction response refresh. Existing worker-runtime PGlite fixture now executes actual additive0046 SQL after its legacy0044 dependency slice. Full TypeScript PASS at intermediate source. Minimal queue fixtures do not certify canonical receipt/use authority or PostgreSQL concurrency.

A found a concrete pre-existing failure-metadata lock-order inversion: UPDATE locks event before0044 trigger requests workspace/state, whereas coordinator locks workspace/state before event. Root/C requested real two-connection RED before narrow workspace-first repair; that repair and final source hashes remain pending. Root also approved minimal coordinator ACK counter saturation only with a real boundary test. No final source freeze/acceptance is claimed by this intermediate report.

All new sharing/readiness remains unavailable; operational backup/restore/retention and external alert delivery are not certified. PR113/122 and deferred commercial/supplier/advanced Identity remain outside scope.

## Prefix repair after actual native RED

C captured deterministic PostgreSQL40P01 deadlock in w03-retry-native-lock-real-red.log (4.25s), using two actual connections and the actual failure method/coordinator. Root then authorized the narrow repair: failure metadata now explicitly locks identity_workspaces first, then intelligence_workspace_state, before its event UPDATE. No state insertion, owner impersonation, new authority, SQL function or0046 dependency is added by these two SELECTs. This repair can be ported independently to preceding default-delivery work. ACK counter handling remains separate.

After repair, focused43portable PASS (`/tmp/w03-retry-portable-prefix-20261211.log`); eight-file Biome exits0 with one pre-existing handlers info diagnostic; diff check PASS. Minimal PGlite fixture now honestly includes a workspace state table/row; no positive concurrency authority is stubbed. Backoff test also executes the intmax attempt boundary without overflow. Native lock GREEN and final optional ACK boundary result are pending execution owner evidence.

## Eight-file source handoff

The four substantive production files and four portable files are frozen for independent review. Exact SHA-256 manifest: `/tmp/backend-w03-outbox-retry-reporting-source-hashes-20261211.json`. Optional coordinator ACK saturation is explicitly separate and remains unchanged pending C's actual boundary RED; it does not hold review of the substantive eight-file increment. Root/C native and independent review outcomes must be appended by their owners before acceptance.

## Final narrow ACK saturation after causal native RED

C's w03-retry-native-intmax-ack-causal-red.log (3.10s) captured actual22003 from delegated real ACK transaction on a genuine event with attempts2147483647; receipt rolled back and delivery remained0/pending1. Following root authorization, only coordinator's ACK attempt increment now uses the same saturating CASE as failure accounting. No receipt/currentness/capability/generation/ACK/audit condition changed. Exact coordinator SHA-256 ddb715f2d0fa8a1c2e59e6947031d4d200760ae5eb67f4de6dd574a417ab652a. Other eight source hashes unchanged; source manifest now lists all nine frozen files. Targeted coordinator Biome and diff checks PASS. C is running actual affected native GREEN/matrix; no native acceptance claimed by author. Final portable/type runs are recorded separately when complete.

Final author verification on frozen nine-file source: five portable suites50PASS (`/tmp/w03-retry-portable-final-20261211.log`), full TypeScript noEmit/nonincremental PASS (`/tmp/w03-retry-types-final-20261211.log`), scoped Biome exits0 and diff check PASS. No further source changes planned. Actual native boundary/matrix and independent review remain execution-owner gates.
