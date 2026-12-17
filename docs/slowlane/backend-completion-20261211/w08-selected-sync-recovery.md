# Recover an Analytics sync

A sync can be accepted before the browser receives its response. The owner can retry the same source, time range and key for up to 24 hours. A status read can also fail after the server acknowledges the command. In that case the same view offers a read of the selected run. A new request always requires a separate action.

## What the dashboard checks

- The status endpoint returns the source ID alongside the existing run ID, state, attempt, next attempt and interval. The client checks both IDs and both boundaries before presenting the result. A stored run ID alone does not prove which request originated it.
- A refresh never queues work automatically. A restored selection can be checked independently of a new measurement read. Verifying its original receipt is a separate, deliberate replay under current owner authority.
- A changed source configuration, a superseded run or an early processing limit can leave a partial state without proving coverage. Only known reasons have specific user messages. A scheduled retry is distinct from a terminal failure. No arbitrary provider detail is displayed.
- A definitive rejection is distinguished from a transport failure. A later refusal does not resolve an earlier lost response. A conflicting original key cannot be resubmitted from the recovered selection. A newer stored selection is left alone.
- Refreshing measurements uses the selected run's fixed interval across all readable sources. It does not replace an earlier source selection or treat the result as evidence that every source was fetched. Recompute uses the displayed interval.

## Evidence and limits

[Source hashes and test logs](evidence/w08-selected-sync-recovery) include the failing cases and corrections. The original status projection failed one selected PostgreSQL case because the source ID was absent. The corrected case passed, followed by all 30 tests in the Metrics configuration suite on 45 migrations. It exercises concurrent commands, changed parameters, a controlled worker fetch, membership changes and exact replay. The separate client tests use the real workspace provider, controlled authentication and a simulated HTTP transport.

The final local run passed Next route generation, TypeScript, scoped Biome with one existing date-comparison warning, and 312 tests in 20 suites. Earlier review reproduced misleading coverage, refusal, failed storage removal, stale notice and quota failures. The last two cases blocked the browser storage getter and its read method separately. All 71 sync cases passed. The final independent rerun covered 26 selected cases and filtered out 61. Counts overlap.

Only bounded recovery metadata is written to session storage. When a browser blocks storage, this page can remember a rejected selection using its context and nonce. A full page reload with inaccessible storage cannot guarantee that recovery. Stopping recovery does not cancel queued work. No signed-in browser run, live provider, new sharing, deployment or external scheduling is claimed.
