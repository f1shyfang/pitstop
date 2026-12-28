# Brand refresh queue telemetry

Verification note for [#353](https://github.com/f1shyfang/pitstop/issues/353)
(`BRAND-S6A`), extending the telemetry coverage started in #233. It records how
the `refresh_queue` / `refresh_sweep` events relate to persisted
`brand_refresh_jobs` rows, the query an operator runs to check that relation
locally, and the failure response for each degraded path.

The scoped regression test is
`apps/web/src/modules/brand/presentation/telemetry.test.ts`
(`Brand refresh telemetry against persisted queue state`). It runs the
production `BrandRefreshJobs` repository and `DurableBrandRefreshRunner` against
an isolated PGlite database built from `drizzle/0000`–`0003`, and captures the
events the production emitter writes to `console.info`. No queue counter is
asserted against a hand-built fixture.

## Scenario matrix

| Scenario | Persisted assertion | Telemetry assertion |
| --- | --- | --- |
| One committed enqueue | One `queued` row plus one `refresh.create` receipt; counters `1 / 1 / 0` and oldest age under 2 s | Exactly one `refresh_queue` sample equal to the stored counters, one `request` event with `outcome: "committed"`, and one `save_committed` |
| Rolled-back enqueue | No row, no receipt; counters `0 / 0 / 0 / 0` | One `request` event with `outcome: "unavailable"` and no logical event |
| Duplicate completion | First `completeInTransaction` returns `true`, the replay returns `false`; the second `markApplied` is rejected as a conflict and the row keeps a single revision bump | Two `request` events and exactly one `suggestions_applied` for the same idempotency key |
| Expired lease | A `running` row with `attempt_count = 2` and a lapsed lease counts as active, runnable and delayed; after one sweep the row is `failed` with `LEASE_EXPIRED` and the counters are zero | One `refresh_sweep` with `outcome: "completed"`, `failed: 1` and no `offeredSuggestionCount` |
| Lost initiator membership | A `queued` row without a membership counts as active but not runnable | The sampled event equals the stored counters exactly |
| Throwing sink | The job still commits and completes with its suggestions | Delivery failures stay isolated; no fallback log and no change to the result |

Raw content never reaches the log stream: the enqueue URL snapshot, the
idempotency key, workspace and actor identifiers, the job identifier, and
extracted suggestion values are all asserted absent from the serialized events.
The post-commit event carries only a SHA-256 `eventId` scoped to
`[event, operation, workspaceId, actorId, idempotencyKey]`.

## Local query

The sample and the operator query must agree. Run both against the same
database; `pnpm --filter @repo/web db:studio` or `psql "$DATABASE_URL"` is
enough for a loopback development database.

```sql
SELECT
  count(*)::int AS active,
  count(*) FILTER (WHERE active_member.user_id IS NOT NULL AND (
    (jobs.status = 'queued' AND jobs.attempt_count < 2)
    OR (jobs.status = 'running'
      AND jobs.lease_expires_at < statement_timestamp())
  ))::int AS runnable,
  count(*) FILTER (WHERE active_member.user_id IS NOT NULL AND (
    (jobs.status = 'queued' AND jobs.attempt_count < 2)
    OR (jobs.status = 'running'
      AND jobs.lease_expires_at < statement_timestamp())
  ) AND jobs.created_at < statement_timestamp() - interval '5 minutes')::int
    AS delayed,
  greatest(0, floor(extract(epoch FROM (
    statement_timestamp() - min(jobs.created_at)
      FILTER (WHERE active_member.user_id IS NOT NULL AND (
        (jobs.status = 'queued' AND jobs.attempt_count < 2)
        OR (jobs.status = 'running'
          AND jobs.lease_expires_at < statement_timestamp())
      ))
  )) * 1000))::bigint AS oldest_runnable_ms
FROM brand_refresh_jobs jobs
LEFT JOIN identity_memberships active_member
  ON active_member.workspace_id = jobs.workspace_id
  AND active_member.user_id = jobs.initiated_by
WHERE jobs.status IN ('queued','running');
```

Column meanings, matching `BrandRefreshJobs.queueMetrics`:

- `active` — every `queued` or `running` row, including work that can never run
  because its initiator left the workspace.
- `runnable` — queued rows below the two-attempt limit plus `running` rows whose
  lease has lapsed, restricted to initiators that are still members.
- `delayed` — runnable rows older than five minutes.
- `oldest_runnable_ms` — age of the oldest runnable row, zero when nothing is
  runnable.

The equivalent event is one line per sampling sweep:

```json
{"domain":"brand","event":"refresh_queue","active":1,"runnable":1,"delayed":0,"oldestRunnableMs":3}
```

Compare the four numbers to the query result for the same moment. The two
aggregates read `statement_timestamp()` independently, so the age may differ by
the interval between them; counters must match exactly. A row is runnable for
fifteen minutes after enqueue (`initialRefreshQueueMaxAgeMs`), and a claim
leases the job for sixty seconds.

## Failure responses

| Condition | Telemetry | Response |
| --- | --- | --- |
| A sample is already in flight, the 500 ms `QUEUE_SAMPLE_BUDGET_MS` expires, or the aggregate throws | `{"domain":"brand","event":"refresh_queue_unavailable"}` | The refresh work continues; the sample carries no counters and no row content |
| Candidate lookup throws or the 18 s `BATCH_BUDGET_MS` is exhausted | `refresh_sweep` with `outcome: "unavailable"` and zeroed counters | `503` with `{"error":{"code":"PROVIDER_UNAVAILABLE","message":"Brand backend composition is unavailable.","requestId":"…"}}`, `Cache-Control: private, no-store, max-age=0`, `Vary: Cookie, Authorization` |
| The workspace already has an active job | `request` with `outcome: "conflict"` | `409` with `{"error":{"code":"CONFLICT","message":"A refresh job is already queued or running.","requestId":"…","fields":{"existingJobId":"…"}}}` |
| Admission is inside the 60 s cooldown or the 1 h / 10 job window | `request` with `outcome: "unavailable"` | `429` with `{"error":{"code":"RATE_LIMITED","message":"Refresh rate limit reached.","requestId":"…","fields":{"retryAfterSeconds":"…"}}}` and a `Retry-After` header |
| The emitter sink throws or rejects | Nothing is written; the exception is swallowed | The mutation or sweep result is unchanged |

An accepted enqueue returns `202` with `{"jobId":"…","replayed":false,"status":"queued"}`.

The `503` composition envelope is produced by `runBrandRoute` with its own
fresh `requestId`, so it does not correlate with the `x-request-id` used by the
telemetry events. Correlate an unavailable sweep through the `refresh_sweep`
line and its operation/time span instead of that identifier. The `409` and `429`
envelopes come from the identity route wrapper and do carry the same
`X-Request-Id` header the `request` event records.

## Running it locally

```sh
pnpm --filter @repo/web exec vitest run \
  src/modules/brand/presentation/telemetry.test.ts
```

The suite needs no external service, secret or database server: each case builds
a throwaway in-process PostgreSQL from the checked-in migrations and closes it in
`finally`. Nothing here enables a live provider, a public post, a purchase or
spend, and no #1 deferral changes.

## Boundaries

- PGlite is PostgreSQL compiled to WebAssembly. It executes the shipped SQL,
  including `statement_timeout`, advisory locks and the `FILTER`/`GREATEST`
  aggregate, but it is not the production deployment and proves nothing about
  connection-pool behaviour under real concurrency.
- The authenticated enqueue route, Clerk sessions and the scheduler that invokes
  the runner are not exercised here; only the repository, the runner port, the
  emitter and the response-reporting helper are.
- Live provider extraction, object storage and deployed log collection remain
  unproven and out of scope.
- Timings are asserted with tolerance: counters exactly, and `oldestRunnableMs`
  within two seconds of the operator query.
