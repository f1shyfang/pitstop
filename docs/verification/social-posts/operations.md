# Creative runner staging evidence

**PENDING_HUMAN_APPROVAL · NO-GO for brand_only and rag.** No live invocation,
managed trigger, approval, load measurement or incident drill is recorded.
The only cron in [vercel.json](../../../apps/web/vercel.json) targets relay
pricing. The [runner CLI](../../../apps/web/scripts/creative-runner.mjs)
sends finite requests. A recurring trigger may exist outside the repository.

## Evidence register

Record dated references to restricted evidence for the exact build and
deployment. Use a separate record for each mode. The release owner must sign
off before any production change.

| Gate                | Required record                                                                                                                                            | Accountable role           | State   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------- |
| Authorization       | Isolated deployment, build, allowed tenants and queues, mode, platforms, data rights, test window, [credit and cash limits](pricing.md) and stop authority | Release and funding owners | Pending |
| Continuous service  | Managed scheduler, trigger ID, named operator and escalation contact, region, cadence, timeout, concurrency, retry policy and dated run history            | Operations                 | Pending |
| Scope and isolation | Token rotation reference, exact HTTPS origin, disabled-scope and denial results, zero cross-tenant effects                                                 | Identity and operations    | Pending |
| Capacity            | Per-queue arrival, claim and completion counts, age and deadline distributions, independent mode health and cost totals                                    | Creative and Billing       | Pending |
| Recovery            | Separate and common stops, restart, incident alert delivery, unresolved holds, erasure, backup retention and restore rehearsal                             | Operations and data owner  | Pending |

## Prepare the managed trigger

1. Identify the managed trigger and its operator. If absent, obtain approval to
   provision one in isolated staging. Record its schedule and prevent duplicate
   schedulers. Separate staging credentials, databases, storage, workers and
   provider accounts from production. The endpoint serves **all eligible
   workspaces in both queues**. Never use it to isolate a tenant by request body.
2. Require a verified HTTPS POST to `/api/internal/creative/runner`, no redirects,
   a secret-managed bearer token, and only `creative.jobs.run` in
   `INTERNAL_JOB_SCOPES`. Send JSON containing only `limit` from 2 through 20.
   The shared handler allocates at most half rounded up to social and gives
   remaining slots to media. The route allows 120 seconds and the existing
   CLI waits up to 135 seconds. Disable automatic retries on ambiguous results.
   Account for actual run duration, overlap, cold starts and missed ticks.
3. Follow the [rollout runbook](../../social-generation-runbook.md) and
   [production decisions](../../social-production-decisions.md). Require owner
   approval for the full possible cost of **both** queues, enforce external
   spending caps, and preserve historical verifier settings for existing holds.
   Do not insert health rows or seed balances to pass verification.

## Bounded staging check

The [verifier](../../../apps/web/scripts/verify-social-runner.mjs) can initiate
paid work. Run it only in the approved window. Confirm the hostname against
the deployment owner’s trusted inventory. A staging-looking hostname alone
cannot establish isolation. Coordinate with the managed trigger to avoid
unplanned extra dispatch. Supply these settings through the approved job
environment. Keep secrets out of commands, reports and logs.

| Setting                                                     | Requirement                                                                                                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `VERIFY_SOCIAL_STAGE_HOST` and `VERIFY_SOCIAL_STAGE_ORIGIN` | Lowercase DNS name containing a stage, staging, preview or test label, plus the exact matching HTTPS origin without a port or trailing slash |
| `CREATIVE_RUNNER_URL`                                       | Exact origin followed by `/api/internal/creative/runner`, without user info, query or fragment                                               |
| `INTERNAL_JOB_TOKEN` and `INTERNAL_JOB_SCOPES`              | Isolated staging secret and exactly `creative.jobs.run`. Independently verify the server’s scope configuration                               |
| `VERIFY_SOCIAL_INTERVAL_SECONDS`                            | Integer from 2 through 30 for three sequential authenticated starts                                                                          |
| `SOCIAL_HEALTH_MAX_AGE_SECONDS`                             | Actual deployed value, at least twice the requested interval for this check                                                                  |
| `VERIFY_SOCIAL_EVIDENCE_DIR`                                | Fresh absolute directory outside the checkout, with an existing private parent                                                               |
| `VERIFY_SOCIAL_SPEND_APPROVED`                              | Set to `YES` only after dated spend and staging approval. This flag cannot enforce a cost ceiling                                            |

```sh
node apps/web/scripts/verify-social-runner.mjs --verify-staging
```

The first POST omits credentials and requests one slot, which the shared
handler cannot execute. Require HTTP 401 with `UNAUTHENTICATED` before
sending a token. Then require three HTTP 200 responses with unique request
IDs, no caching and integer counts satisfying
`0 ≤ completed ≤ claimed ≤ 2` per call. At most six claims are possible
across the three calls. A claim may advance a stage. It does not establish
a delivered result or bound the cost in credits.

Each response must finish within the chosen interval. Starts more than one
second late fail the check. This short timeout can leave work running on the
server. Never replay an interrupted check automatically. Investigate existing
effects first. Exit 2 indicates refused configuration or an unavailable
evidence directory. Exit 1 indicates a failed or interrupted check or failed
evidence write. Exit 0 records finite observations only. Keep the private
`runner.json` containing UTC times, monotonic offsets, elapsed times and
aggregate counters. A missing file, a failed check or idle counters cannot
prove queue progress. Retain the managed scheduler’s own history separately.

## Measure continuous operation and rehearse failure

- **Load.** Run an approved mixed backlog on X and LinkedIn, then each queue
  alone. Capture successive scheduled starts and finishes, stage transitions
  and separate media and social drain counts from authorized operational
  telemetry. Cover cold restarts and two competing workers. Verify a newer
  permitted job advances past revoked or obsolete work, no duplicate provider
  effects or reservations, and no claim count above the submitted limit.
- **Deadlines.** Measure enqueue to first dispatch under 600 seconds and
  first dispatch to final result under 180 seconds for preparation, recovery
  and validation or 480 seconds for generation and refinement. Respect any
  earlier admission deadline. Report sample sizes, p95, maximum, misses and
  first failures for each operation type. Require both worker and settlement
  checks to remain younger than the deployed health interval for each
  approved workspace, platform and mode. Page before remaining time falls
  below the next scheduled start plus measured execution time and jitter.
- **Denial and stop.** In isolated staging use a disabled service scope and
  require HTTP 403 with no new claim. Pause the trigger until proof expires
  and verify the next authenticated capability read fails closed. Resume the
  trigger and require fresh independent proof. Drill each mode stop and a
  common stop under signed control. Verify no new intent for stopped work,
  healthy text during a retrieval-only stop, continued media progress,
  settlement, expiry and cleanup. Require fresh proof after reapproval.
- **Incidents.** Alert the named operator on missed ticks, queue growth,
  stale or mismatched checks, exhausted allowances, unresolved receipts,
  duplicate effects, unexpected costs and cleanup backlog. Stop new work
  before the approved ceiling is exceeded. Keep uncertain holds pending,
  inspect the scoped settlement review list and require signed proof for late
  decisions. Exercise alert receipt, acknowledgement and escalation.
- **Restore.** Record diagnostic purges within 24 hours. Rehearse restoration
  on an isolated copy under the approved backup policy. Apply deletion
  records, access revocations and replay tombstones before allowing reads.
  Verify financial evidence survives, erased content stays unavailable and
  no provider work restarts from a lost response. Obtain a fresh owner
  decision before resuming the affected mode.

## Local regression check

```sh
node --test apps/web/scripts/creative-runner.test.mjs apps/web/scripts/verify-social-runner.test.mjs
```

These tests use synthetic authentication and simulated HTTP and timing. They
supply no managed-service, deployment or spending approval.
