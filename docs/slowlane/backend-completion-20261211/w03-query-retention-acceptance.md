# W03 terminal research-query retention

This increment implements the existing Intelligence implementation-plan Slice 4 requirement to remove terminal research query text after 24 hours. It depends on the existing authenticated default worker and canonical Pilot/legacy job contracts. It adds no migration, provider, payment or sharing requirement. Commercial payments, supplier purchasing and advanced Identity remain deferred.

Acceptance criteria:

1. The default worker removes query text only from known Pilot/legacy terminal jobs with a non-null finished_at at least 24 hours old. Queued, running, recent and unfinished jobs remain unchanged. Verify the exact database-clock boundary.
2. Clear Pilot input_refs irreversibly; strip legacy query keys while preserving unrelated references and order. Preserve opaque admission commitments, financial proof, job identity and terminal state. Verify genuine captured and held/unknown financial outcomes without inventing positive receipts.
3. Run cleanup before provider work with the existing genuine service capability, a ten-job bound, shared deadline/signal and nonblocking workspace/state/job locks. Skip busy workspace locks before the workspace page limit; busy work remains discoverable. Preserve tenant isolation and continue admitted cleanup after requester removal.
4. Record one content-free system audit in the same transaction as each scrub. An audit failure rolls back the batch. A reconstructed invocation can retry; replay cannot duplicate the audit or resurrect query text.
5. Return truthful terminalQueriesCleared and terminalQueriesPending counts, including skipped eligible jobs in pending. Pending work requests continuation; existing job/outbox results retain their meanings.
6. Verify actual default HTTP and CLI entry points, canonical native persistence/guards, bounded failure and concurrency behavior, portable contracts, types and independent review. Require fresh committed-head CI before merge.

Limits: controlled provider responses establish local protocol behavior, not live integration readiness. Cleanup requires worker invocation; no strict wall-clock purge or deployed schedule is claimed. Backup TTL, restore handling and new-sharing readiness are separate unfinished requirements. This increment does not accept the whole W03 workflow or any grouped obligation solely from test totals.

Concurrency qualification: supported writers take the Identity workspace lock before state/job or original financial-proof locks. The native fairness case proves skipping a busy workspace before the page limit. Independently busy deeper rows or missing state can leave a selected page unproductive and later work pending; counts and continuation expose that limitation, without claiming universal fairness or introducing a new scheduling policy.

The pre-change native failure used genuine Pilot admission, one controlled provider response and actual captured terminal settlement. After aging only terminal finished_at beyond 24 hours, the mounted default worker left the query intact. Source and native verification are separately owned; raw failures and source pins are retained with the final evidence.
