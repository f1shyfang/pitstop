# Selected existing-clock W03 maintenance contract and receipt classification

Read-only proposal before production GO; current checkout content-retention-20261211 at130950/current35. C owns new native suite/helper and is reproducing three genuine default-worker failures. No schema/SQL/CI/native changes or runtime effects by this author. Existing112 scope, new-sharing unavailability and financial deferrals unchanged.

## Ordinary receipt allowlist: every actual consumer

Exactly12 operation strings proposed for expiry cleanup:

| Operation strings | Actual writer/replay and remaining consumers |
|---|---|
| competitor.update | Intelligence handlers.ts:~985 uses executeIdempotently; current-expiry replay reads current competitor. No capacity mutation/preflight path for update. Billing owner receipt operationMap only create/archive. |
| audiences.replace | handlers.ts:~1227; executeIdempotently, versioned audience-set result. Consumer domain reads audience rows/versions; no original financial receipt reader. |
| evidence.create, evidence.correct, evidence.redact | handlers.ts:~1320/1380/1450; ordinary same-transaction idempotency. Receipt source links support later source scrub; no financial original lookup. Source ledger/tombstones survive ordinary receipt expiry, and raw evidence/revision/source relationships remain. |
| insight.create, insight.edit, insight.accept, insight.archive | handlers.ts:~1540 and dynamic insight.${action}:~1610. Ordinary idempotency only; source/citation/research-use consumers read actual insight/source versions, not these receipts. Receipt-source links aid scrub; expiry removes only receipt+its links. |
| opportunity.create, opportunity.revalidate, opportunity.archive | handlers.ts:~422 dynamic opportunity.${action}; strict schemas allow exactly create/revalidate/archive. Consumer reads actual opportunity/insight/audience/research-use rows. No financial receipt lookup; source associations support redaction. |

All these use application/idempotency.ts::executeIdempotently → findReceipt(now) (only expires_at>now), saveReceipt(+24h), safe ID/outcome metadata and optional receipt_sources. Remaining direct receipt consumers are repository.scrubEvidence/associateResearchReceiptSources, whose job-discovery/result association is specifically operation='research.create', not an allowlisted family. Schema receipt_sources FK is NO ACTION, so delete its exact composite children and parent atomically under the same receipt/workspace lock. Never remove unrelated citation/research-use/outbox/ledger rows.

Preserve competitor.create and competitor.archive regardless of expiry/state: actual findPilotOwnerReceiptRegardlessOfExpiry + pilot-capacity-evidence.ts reader does so deliberately. Billing opening receipt locators explicitly restrict to those operations, while capacity effects and request-binding scrub validate original Intelligence receipt rows. Preserve research.create and research.cancel in both legacy/Pilot protocols, irrespective of current settlement state/expiry. Canonical0023 family proof explicitly joins research.create; cancellation still refers to an original operation. Unknown operations (including any future competitor.restore) are NOT allowlisted, never deleted, and do not count as due ordinary maintenance. No negative current-binding existence heuristic or blanket prefix match substitutes for this exact list. No Billing/protocol row is modified.

Proof search covered non-test/non-schema application source references to intelligence_mutation_receipts/receipt_sources and all findReceipt callers; Brand's similarly named findReceipt is a separate store. Billing pilot-schema.sql direct reads resolve only registered competitor original references; preserved current canonical0021/0022 and0023 remain authoritative. Future new receipt operations require an explicit consumer audit before joining the list.

## Eligibility and local erasure

- Evidence: unredacted head with oldest retained revision captured_at <= CURRENT_TIMESTAMP-interval'365 days'. A fresh correction/current revision never extends old content. Recheck current head/version and all-revision due condition after workspace→state→source locks, then call existing scrubEvidence: valid active erasure key, original coverage/tokens BEFORE wipe, every revision/body/URL/identity, dependent insight text/opportunities, complete associated query graph, Pilot cancel intent (no premature terminal), generation + genuine Planning outbox. Existing redacted reason unchanged, new content-free system expiry audit.
- Independent insight: status<>'redacted' and created_at <= same cutoff, including archived/stale/accepted/draft content. updated_at is never a retention clock. Scrub title/body/provider_metadata and mark redacted/version successor under the same fence; preserve cited evidence and opaque links/proof. Archive dependent opportunities, scrub its ordinary receipt metadata/associations as permitted, and emit actual redacted insight locator + generation for Planning. Do not expire healthy cited evidence merely to expire one insight.0044 already allows redacted insight events; no schema change.
- Ordinary receipts: exact allowlist + expires_at<=CURRENT_TIMESTAMP. Locks/recheck scope by workspace/actor/operation/key; delete exact links then row atomically. Source/job query graph is scrubbed first; protected research originals remain available for later graph discovery and original reconciliation.

Earlier licensing is separately explicit actual trusted policy input; none is inferred from PUBLIC_SOURCE_POLICY_SHA256 or secret age. This increment enforces selected conservative maximum clocks without adding a numerical license configuration or expanding live ingestion/private sharing. It makes no earlier-license-compliance/deployment claim. No new reason field/index/migration is justified.

## Worker placement, boundedness and results

Preserve existing terminal-query cleanup before providers. New maintenance runs after that existing cleanup and BEFORE Pilot batch/provider work, using genuine intelligence.jobs.run without membership/old-owner requirement. Keep existing job/time/outbox limits and max10 actual Planning deliveries unchanged. New content expiry cap10 (evidence+independent insight units); receipt cap10 separately, all new maintenance/audits in one supplied transaction. Query cleanup remains its existing separate transaction. Audit failure rolls back all NEW content/receipt batch writes and prevents provider work in that invocation.

Select eligible workspace prefixes before LIMIT and lock Identity workspace SKIP LOCKED → intelligence state SKIP LOCKED → eligible content/receipt rows; recheck time/capability/deadline before locks/writes. Busy/deadline work remains due and continuation true. No provider/storage network call, copied new content, forged owner, nested transaction or table-wide unbounded delete. Actual keys/known payload are used only inside the local erasure adapter, not returned/logged.

Proposed additive internal WorkerResult fields: evidenceExpired, insightsExpired (independent units only; source cascade is not double-counted), ordinaryReceiptsCleared, expiredEvidencePending, expiredInsightsPending, expiredOrdinaryReceiptsPending. Counts at final return reflect actual remaining eligibility after source/terminal work; continuation ORs these due counts alongside existing query/outbox/job continuation. Protected receipts intentionally retained are excluded from ordinary pending counts. Missing active key fails source erasure closed rather than reporting completion; required old lookup keys/history continue governing NEW content separately. No hard purge deadline without worker invocation.

## Exact intended ownership after GO

Production only:
- intelligence/infrastructure/drizzle-repository.ts: owning bounded selectors/counts, existing all-revision source scrub reuse, independent insight scrub, exact ordinary receipt cleanup.
- intelligence/infrastructure/worker-runtime.ts: capability-bound maintenance before providers, same-AppTx audits and truthful final counts.
- intelligence/application/worker.ts: additive result DTO.
- NEW intelligence/application/content-retention.ts only if useful to share the exact operation allowlist/typed maintenance result (small finite constants, no policy framework).

Portable tests only: NEW intelligence/infrastructure/content-retention.pglite.test.ts; existing worker-runtime.test.ts and application/worker.test.ts; directly affected worker DTO fixtures in Intelligence if compiler identifies them, announced before edits. No erasure schema/adapter/Planning source change anticipated; any demonstrated additional need returns to root/owner review first. C owns NEW content-retention.postgres.integration.test.ts + helper; root owns docs/CI/schema. Production remains untouched until C's three genuine REDs + root contract GO.
