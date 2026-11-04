# Relay chat switching verification

Verified on 4 November 2026 against native PostgreSQL 17 and the production history handler and ChatThread component.

## Cause and change

Every saved conversation GET rehydrates its cited answers through `DatasetService.readAnswer`. The history handler starts the reads concurrently. Each read previously acquired the same workspace row with `FOR UPDATE`, so the database serialized them.

The read-only method now takes `FOR SHARE` inside its own transaction, then performs the existing membership, eligibility, exact revision, and content hydration checks. Generic `scope` and mutation locks remain exclusive. The public answer and chat interfaces stay unchanged. PostgreSQL documents [the compatible reader locks and their conflicts with writers](https://www.postgresql.org/docs/17/explicit-locking.html#LOCKING-ROWS).

## Controlled measurements

Each sample loads 20 cited answers through `createHistoryHandler` and the real dataset service. The fixture has one current eligible source reused by the answers. Clerk identity and the conversation repository are fixture boundaries. Source storage and SQL authorization are real. Each version warms up once before its timed request. Five samples per version alternate baseline, fixed, baseline, fixed. Every request returns 20 correctly hydrated answers, performs 60 application queries, and reports zero errors.

The controlled round-trip case inserts a 20 ms delay after each application SQL response, while keeping the transaction open. It models query round trips, not measured production networking. Transaction begin and commit latency is not injected. The production five-connection pool stays unchanged.

| Version | Injected query delay | Median history load | Range over five runs |
| --- | --- | --- | --- |
| baseline | 0 ms | 29.8 ms | 25.3 to 70.4 ms |
| fixed | 0 ms | 13.2 ms | 11.0 to 18.2 ms |
| baseline | 20 ms | 1362.8 ms | 1309.2 to 1387.6 ms |
| fixed | 20 ms | 267.7 ms | 265.7 to 297.6 ms |

Separate profiling runs sampled `pg_stat_activity`. The baseline showed transaction-ID and tuple lock waits. The fixed run showed no lock waits. Profiler runs are excluded from the table. The fixed controlled result is limited by four waves of five transactions, each with three delayed queries. Query count and pool size remain unchanged.

The machine had eight logical CPUs and other active workloads. Alternating samples reduces drift. The controlled gap exceeds the observed variation. The loopback result is secondary because short local runs are sensitive to host noise.

## Browser reproduction

A native Firefox test loaded the production ChatThread and citation renderer against this history handler and PostgreSQL fixture. It used a production React bundle with fixture identity and route selection. The controlled delay was active. A saved-chat switch visibly entered the loading state and then rendered the correct chat and citations.

The single observed baseline switch took 1,367 ms from click to rendered heading. The fixed switch took 307 ms. These observations corroborate the component behavior and are not repeated production UI measurements. This does not certify a real Clerk session, Next.js navigation, or deployed latency. Plain-text histories without library answers do not take this locking path.

## Regression checks

The native PostgreSQL test pauses two readers after they acquire their locks. Both must reach hydration before either releases. It observes a supported permission revocation waiting behind those readers, then confirms the next read rejects the revoked source. It also tests a writer-first revocation and verifies that two ordinary scope mutations remain exclusive.

The overlapping-reader test fails against the original code with `Timed out waiting for both readers at source hydration.` All three native tests pass with the fix. The corpus tests additionally check disabled membership, disabled workspace, changed revisions, suspended posts, and source permission revocation. Existing history tests preserve per-answer redaction.

Run the opt-in native test with a loopback database named `slowlane_test_history` and the pgvector extension available.

```sh
DATASETS_HISTORY_TEST_DATABASE_URL=postgres://localhost/slowlane_test_history pnpm --filter @repo/datasets-infrastructure exec vitest run src/history.postgres.integration.test.ts
```

The test creates a unique schema and removes only that schema. Routine package tests skip the native test when its database variable is absent. Native PostgreSQL concurrency is therefore a separate required check for this locking change.

The benchmark scripts, raw alternating samples, SQL profiles, and browser fixture are retained in the task's local evidence directory `/tmp/relay-chat-switch-evidence`. They are diagnostic artifacts, not application routes or authentication bypasses. No production benchmark or deployment was performed.
