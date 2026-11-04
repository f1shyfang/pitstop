# Brand job scheduler

This scheduled-only Cloudflare Worker invokes the production Brand refresh runner and Creative media recovery every minute. It has no public trigger. The targets are fixed HTTPS URLs, manual redirect mode rejects every non-2xx response, and responses are limited to 16 KiB. Each invocation reports only the runner name, HTTP status and failed-work count. Failure logs add a fixed error-class category without provider messages or response bodies.

Brand processes at most one job. Media recovery claims one row under a 120-second fenced lease and has a 90-second server budget. The Worker waits up to 25 seconds for Brand and 95 seconds for media independently. It does not retry requests. A failed request or nonzero failed-work count fails the scheduled event.

## Provisioning

Before creating the Worker, verify that `slowlane-brand-jobs` does not already exist in the configured account. Verify that production does not already have `INTERNAL_JOB_TOKEN` or `INTERNAL_JOB_SCOPES`. Existing credentials require coordination rather than replacement.

Generate a printable random token of 32–256 characters. Save it as a Sensitive Production `INTERNAL_JOB_TOKEN` in Vercel and as the encrypted `INTERNAL_JOB_TOKEN` Worker secret. Use stdin or a protected local file. Never pass its value as a command-line argument or commit it. Set Production `INTERNAL_JOB_SCOPES` to `brand.jobs.run,creative.jobs.run`.

Deploy with Wrangler from this directory after reviewing the source. For initial provisioning, use a temporary config with `triggers.crons=[]`, provision the secret, then deploy the checked-in config to enable the schedule. Keep `workers_dev` and `preview_urls` disabled. An HTTP invocation always returns 404.

Observe an actual scheduled event and successful authenticated idle responses. Cloudflare trigger propagation can take up to 15 minutes. Enable `BRAND_REFRESH_SCHEDULE_CONFIGURED=true` only when the schedule exists and authentication has been verified, then complete an isolated website refresh and record its result before declaring production ready. The marker alone does not prove the scheduler works.

## Verification

Run `node --test ops/brand-jobs/worker.test.mjs` from the repository root. The Brand native workflow runs these tests alongside the PostgreSQL quota and lease tests. These controlled tests do not prove live credentials or scheduled execution.

Record the deployed Worker version, schedule, application revision and successful scheduled acceptance in the release evidence. Do not record the token, request headers, website contents or provider errors. Disable the schedule with `triggers.crons=[]` and redeploy if the runner must be stopped; deleting the config key does not remove an existing trigger.
