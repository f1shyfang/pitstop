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
