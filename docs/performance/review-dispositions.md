# Performance implementation review dispositions

This is a working response to the consolidated review. “Implemented” records a code change only; it is not a production acceptance claim. The post-freeze Identity foundation and isolated PostgreSQL are not present in this checkout, so shared transaction integration and database execution remain open.

| ID | Review concern | Disposition |
| --- | --- | --- |
| R1 | Identity transaction, workspace authorization fence, guarded routes/envelopes | Open. Current identity port resolves context separately and repositories own their transaction. Must be changed to shared `AppTx` with the published Identity adapter; default handler remains fail-closed. |
| R2 | Stable analytics evidence snapshot and compatible definitions | Partially addressed. Reads are in repeatable-read read-only transaction and per-metric definitions are checked. Exact shared workspace transaction is still open under R1; multi-source definition compatibility is rejected for totals. |
| R3 | Unsupported metric completeness and authoritative interval coverage | Addressed in code, needs DB proof. Unsupported metrics no longer make completeness false. Complete newer runs replace overlapping coverage only for the same metric/definition/dimension partition. |
| R4 | Refreshing unchanged or corrected provider data | Addressed in code, needs DB proof. Semantic payload hashes distinguish unchanged refreshes; complete newer coverage revalidates corrected ranges. |
| R5 | Spend totals and unknown/cumulative/overlapping data | Partially addressed. Spend is isolated from other metrics and bucketed by currency and definition; null and cumulative components remain unknown. Partitioned spend remains partial until dimension coverage can be mapped safely. |
| R6 | Conversion revisions without token linkage invalidate attribution | Addressed in code, needs DB proof. Every advancing conversion revision queues attribution work, nullable linkage represents unknown history, and result reads join only results for the current conversion revision. |
| R7 | Source/token namespace fence | Addressed in code, needs DB proof. Conversion and touchpoint imports verify the authorized namespace against the active source row. |
| R8 | Stale click correction removes old retained click | Addressed in code, needs DB proof. A correction into the expired window invalidates and removes the prior click before recording a purged history gap. |
| R9 | Coverage updates invalidate all affected conversions | Addressed in code, needs DB proof. Coverage changes enqueue the full supplied interval; click changes still use the 7-day attribution window. |
| R10 | Learning creation and decision acceptance use current evidence | Addressed in code, needs DB proof. Learning reads current heads under repeatable-read and source share locks; acceptance rechecks heads plus exact fresh coverage while holding source locks. Acceptance fails closed without Planning's same-transaction port and becomes `handed_off` only after a transactional acknowledgment. Shared `AppTx` alignment remains under R1. |
| R11 | Concrete provider protocol edge cases | Partially addressed. YouTube Analytics and Meta Insights are real adapters. Tests cover Meta dangling cursors and local-day parameters, stable retry hashes, unsafe YouTube numbers, sanitized errors and page contracts. More complete pagination/range and provider fixture coverage remains. |
| R12 | Bounded fenced jobs, attribution/retention dispatch, authenticated runner and Planning acknowledgement | Partially addressed. Added a bounded fenced sync runner, internal route and CLI composition point, both requiring opaque service capability/connection ports and failing closed by default. Claim and page persistence still use module DB transactions instead of shared service `AppTx`; attribution and recurring retention workers remain open. |
| R13 | Refund/correction adjustments and net revenue | Open. Migration has an adjustment table, but no validated import/read/aggregation path yet. |
| R14 | Exact-millisecond range validation, amount/currency pairing, ignored filters | Partially addressed. Range spans use raw ISO values, currency/amount are paired, and unsupported creative filters are rejected. Add boundary unit assertions and ensure learning/sync schemas reject every unsupported filter. |
| R15 | Retention TTL, erasure, purged history semantics | Partially addressed. Consent disable advances generation and performs synchronous linkage erasure; click and token retention checks exist. Bounded recurring retention cleanup and retryable erasure jobs are not yet implemented. |
| R16 | Workspace-aware UI and owned exports | Partially addressed. Added `HomeSummary` and `AttributionConsent`; replaced only the Analytics branch paywall. UI currently uses same-origin fetch and must switch to shared Identity workspace client when that foundation lands. |
| R17 | Real PostgreSQL race/isolation/idempotency tests | Partially addressed. Added gated integration tests in `repository.integration.test.ts` for workspace isolation, concurrent first conversion revisions, and idempotency replay beyond the event-age window. They run only with explicit `TEST_DATABASE_URL` and apply migration 0009 to that disposable database. They are skipped in this environment because no isolated PostgreSQL URL is available. Consent race, correction, acceptance-age, and planning-ack scenarios remain to be added/run. |

## Validation snapshot

- Domain/provider Vitest suite: 12 passed.
- TypeScript typecheck: passed after Drizzle schema corrections.
- PostgreSQL integration suite: not run; `TEST_DATABASE_URL` is unavailable. Do not treat this as database validation.
- Native PostgreSQL setup was attempted by the parent and blocked by the environment; no second setup attempt should be made here.
