# Brand website refresh operations

Status: implementation handoff. No production schedule or retention cleanup is configured by this document.

## Capability gate

Website refresh enqueue and the internal worker are unavailable unless all of these are true in the running application:

- `INTERNAL_JOB_SCOPES` includes `brand.jobs.run`.
- `INTERNAL_JOB_TOKEN` is a 32–256 character printable ASCII secret shared only with the authenticated scheduler/invoker.
- `BRAND_REFRESH_SCHEDULE_CONFIGURED=true` is set only after the real scheduled invocation has been created, its authentication has been verified, and a successful isolated job has been processed.
- The configured runtime includes the built-in bounded public metadata extractor.

The boolean is an explicit deployment gate, not evidence that a schedule exists. It must remain unset until the deployment owner records the scheduler name, cadence, target environment, auth method, and successful isolated acceptance. No scheduler resource, cadence, production secret, or schedule evidence is created here. If any prerequisite is missing, `/api/brand/:workspaceId/refresh` returns unavailable before enqueue; the internal runner also rejects unauthenticated requests.

The internal endpoint is `POST /api/internal/brand/refresh-jobs` with `Authorization: Bearer $INTERNAL_JOB_TOKEN` and JSON `{"maxJobs":1}`. It authenticates the `brand.jobs.run` purpose and processes at most one durable job per call. The worker rechecks the initiating member before claim and completion, holds no database transaction during DNS, fetch, or parsing, uses a 60-second fenced lease and at most two attempts, and gives extraction a 15-second overall deadline. The HTTP invocation budget is 20 seconds.

## Development and scheduler invocation

From `apps/web`, run one authenticated invocation with:

```sh
BRAND_REFRESH_RUNNER_URL=http://localhost:3000/api/internal/brand/refresh-jobs \
INTERNAL_JOB_TOKEN="$INTERNAL_JOB_TOKEN" \
pnpm brand:refresh-runner --once
```

For a deployed scheduler, set `BRAND_REFRESH_RUNNER_URL` to the exact HTTPS endpoint. The command rejects redirects, credentials, query strings, and non-HTTPS URLs (except loopback development), sends a one-job request, and prints no token, URL, job ID, response body, or provider detail. Keep the bearer token in the scheduler's secret store; do not put it in source control or command logs. The application also needs `INTERNAL_JOB_SCOPES=brand.jobs.run` and the schedule gate above.

This invocation command is available for manual development and future scheduling. It does not create or imply a production schedule. Production enablement remains blocked until an actual scheduler is configured and its isolated acceptance evidence is recorded.

## Retention and cleanup

Retain refresh creation history and command receipts for at least 24 hours from creation, including dismissed and failed jobs, so admission windows and same-key receipt replay remain correct. Never delete queued or running jobs. No automatic refresh-job or receipt cleanup is installed.

The result-retention duration has not been approved. A proposed bounded policy is to retain terminal suggestions for seven days, while preserving creation history and receipts for at least 24 hours; this proposal is disabled pending an explicit product/operations decision. Do not add a destructive cleanup schedule or promise indefinite result history before that decision. Any future cleanup must use database time, skip active jobs, preserve the 24-hour history/receipt floor, and be reviewed against replay and rate-limit behavior.

## Acceptance record required before enablement

Record the application/dependency revision, isolated workspace/job IDs in the approved evidence store, actual schedule identity and cadence, secret-store reference (never the secret), successful one-job run, extractor version, and deterministic security/lifecycle test results. Keep website URLs, extracted business text, request headers, bearer values, and raw provider errors out of logs. A real isolated public fetch may be blocked by environment network policy; if so, record deterministic test evidence separately and leave production refresh unavailable until an approved real acceptance environment is available.

## Brand outcome monitoring

Look for JSON events with `domain` equal to `brand` in the application server logs.
The server emits these diagnostics after Brand mutations and on authenticated
refresh sweeps. No dashboard, alert delivery or scheduler has been configured
by this change. Use the [scheduler guide](../../../../ops/brand-jobs/README.md)
to check the configured invocation cadence and delivery status.

### Interpreting events

- `request` counts write attempts. Group by operation, outcome and HTTP status.
  A replay counts as another request. A deferred rejection can commit cleanup
  while the requested action still fails. Use `requestId` to join attempts with
  the corresponding logical event.
- `save_committed`, `media_associated` and `suggestions_applied` count distinct
  commands after the authorized transaction commits. A combined product and
  media submission counts as one association. Filter by operation to distinguish
  profile saves, refresh admissions, media changes and other writes. For media
  failures, check `media.updated`, `product.created` and `pronunciation.updated`
  request outcomes. Some product and pronunciation edits involve no media.
- Deduplicate these three logical event types by `eventId` over a rolling 24 hours.
  The ID hashes event type, operation, workspace, actor and command key.
  Persistent receipt replays emit no logical event. Local suppression remembers
  up to 8,192 IDs per process. Aggregate across restarts and workers in the log
  collector. A crash or failed sink can lose events. Never reconstruct missing
  commits from HTTP responses or use these counts for billing or audit.
- `refresh_sweep` reports claimed, succeeded, failed and fenced counts. An
  unavailable sweep failed to look up candidates or ran out of time before
  claiming a returned candidate. A completed sweep can include
  failed jobs. Only a committed extraction contributes `offeredSuggestionCount`.
  Compare totals with `acceptedSuggestionCount` on applied results over a common
  window, allowing for delayed decisions. Profile `correctionCount` counts
  changed or cleared fields previously sourced from extraction. Re-saving
  unchanged text contributes zero. These counts cannot establish content quality.
- `refresh_queue` samples persisted state alongside processing after an
  authenticated candidate lookup, using PostgreSQL statement time. Active
  includes all queued and running jobs.
  Runnable requires current membership and either queued work below the attempt
  limit or an expired running lease requiring retry or cleanup. Age is measured
  from creation. Delayed counts runnable jobs older than five minutes.
  The runner waits at most 500 ms for observation, including pool checkout.
  The aggregate also has a 500 ms PostgreSQL statement timeout. A failure,
  timeout, or still-pending sample from an earlier invocation on the same
  runner emits `refresh_queue_unavailable`. Treat this as unknown queue depth.

### Checks and recovery

Example event with synthetic counts

```json
{"domain":"brand","event":"refresh_queue","active":2,"runnable":1,"delayed":1,"oldestRunnableMs":362000}
```

For a protected export containing only the last 24 hours of JSON events,
these read-only queries count logical writes and identify overdue samples.
Keep raw requests, profile data, URLs and credential material out of exports.

```sh
jq -s 'map(select(.domain == "brand" and .eventId != null)) | unique_by(.eventId) | group_by(.operation) | map({operation: .[0].operation, commands: length})' brand.ndjson
jq 'select(.domain == "brand" and .event == "refresh_queue" and .oldestRunnableMs > 300000)' brand.ndjson
```

Alert if the oldest runnable age exceeds five minutes or if the log collector
has seen no completed sweep in five minutes at a one-minute cadence. Check
scheduler delivery, application health, authentication, database availability
and the log sink separately. Missing logs alone cannot prove a stalled worker.
After recovery, verify completed sweeps and falling queue age. Keep existing
receipts and jobs intact. No persistent heartbeat gate or automatic change to
refresh admission is installed here.

For a controlled check, use an isolated loopback test database and run
`pnpm --dir apps/web exec vitest run src/modules/brand/presentation/brand-route.integration.test.ts`
with `TEST_DATABASE_URL` set to that database. The suite simulates a six-minute
wait, a live lease, expiry and completion without waiting for a real outage.
Verify that no delayed job remains from the fixture. Live alert delivery,
scheduler outage recovery and browser behavior require separate verification.
