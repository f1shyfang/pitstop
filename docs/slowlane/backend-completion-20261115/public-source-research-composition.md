# Public source research composition — 2026-11-15

This increment connects the existing finite pilot research protocol to the actual
Intelligence research routes and operational worker. It supports
`customer_sources` and `trend_sources` through the existing bounded Tavily adapter.
It does not enable Meta competitor refresh, automated analysis/synthesis, or
private-claim sharing into Planning. Pending invalidations remain unacknowledged.

## Deployment prerequisites

The operator must supply `INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256`, a lowercase
64-character SHA256 digest identifying their reviewed policy for public source
licensing, content retention/earlier license expiry, and backup/restore suppression
of erased data. There is no built-in policy, default digest or automatic approval.
The setting records the existing documented operational prerequisite; a test hash
is not evidence that the deployment policy has been reviewed. Changing/removing
this value changes the configuration revision and prevents old queued/in-flight
work from attaching content under the changed policy.

Other real prerequisites are `TAVILY_API_KEY`, a valid
`INTELLIGENCE_RESEARCH_HMAC_KEYRING` (canonical base64url active/retained secrets),
`INTELLIGENCE_IDEMPOTENCY_HMAC_KEY` of at least 32 characters,
`INTELLIGENCE_RUNNER_ENABLED=true`, and Identity's valid `INTERNAL_JOB_TOKEN` with
`intelligence.jobs.run` in `INTERNAL_JOB_SCOPES`. No token or secret is exposed in
capabilities. The capability DTO reports each source family separately under
`research.sourceDiscovery`; `research.privateClaimSharing` remains false.

These deployment prerequisites do not replace current membership or a persisted
pilot grant. Submission requires the current owner and finite pilot research
admission on the caller's exact AppTx; current members may read job status. No
commercial subscription, purchase or fake plan is added.

## Durable behavior and limits

The existing admission coordinator persists the v1 operation, child plan,
permanent request binding, receipt, finite hold and audit atomically. Exact replay
is resolved before provider/runner/policy admission checks, so outages cannot
convert replay into a second reservation. Loss of required retained digest keys
still fails closed rather than guessing request identity.

Both the internal worker route and CLI reach the same persisted v1 source worker.
Legacy-accounted jobs retain their separate lifecycle and cannot be claimed as
pilot work. Each provider authorization commits before HTTP; only genuine
persisted usable observations authorize pilot capture. A real zero-result outcome
releases the hold. Known outcomes can reconcile after authority loss without
reattaching content. Cancellation records owner-authorized intent on the user's
AppTx, then the purpose-scoped worker proves non-submission or retains uncertain
commitments. Cancellation remains available when provider, policy and content
HMAC configuration is missing.

Unknown dispatched work is not redispatched or released on restart. The existing
execution service can retry/reconcile a private known-result handle in the same
invocation; a lost process/ambiguous provider outcome without such a handle stays
held until genuine reconciliation evidence exists. This increment does not invent
a Tavily provider lookup or recover an outcome from a request ID.

Public local discovery follows the domain's explicit distinction from private
claim sharing (`domains/intelligence/contract-requests.md:57–62` and
`feature-planning/intelligence/implementation-plan.md:84–88`). This does not close
the separate missing Planning consumer, durable downstream receipts, or broader
privacy/retention acceptance obligations.

## Bounded verification

The initial actual research-jobs POST regression returned HTTP503 rather than an
accepted command. With the composition bound it reaches pilot admission and
returns the endpoint's existing HTTP202 envelope.

Portable targeted verification: 65 tests passed across five files, zero skips,
covering actual route forwarding, configuration policy/digest/scopes readiness,
runtime audit registration, legacy worker behavior and existing pilot execution.
Web TypeScript check passed with `--noEmit --incremental false` after the shared
schema work's type correction. Scoped Biome completed; an existing unrelated
`noUselessTernary` informational diagnostic in handlers was preserved.

The new native route suite executed 13/13 tests, zero skips, against the explicitly
allocated local research database using the canonical migration fixture. It uses
actual pilot enrollment, Identity membership/AppTx checks, public POST/status/
cancellation routes, internal worker/CLI, producer evidence verifier and persisted
meter settlement. Actor identity, Tavily transport and public-policy approval are
controlled test prerequisites; this is not real Clerk or live-provider proof.

Covered native journeys: accepted command and permanent replay/conflict; genuine
source output and settlement; replay/new-work rejection during configuration
outage; queued cancellation with provider/policy/keyring/digest absent; ambiguous
transport with no resend/release; known result after grant revocation with no
content; outsider/missing-session denial; member read and owner-only mutation;
20 finite holds/21st denial; CLI zero-result release; family capability limits.

Independent review reproduced a runner budget defect: waiting on the actual
producer lock consumed the 100ms budget, but provider HTTP still started after
the lock released. The new native regression reproduced this failure before
the fix. Dispatch now checks the live budget after the final blocking producer
authorization work and after its acknowledged COMMIT; Tavily receives the
runner's live abort signal/deadline and recalculates its remaining HTTP timeout.
Additional native checks cover COMMIT acknowledgment delayed past the deadline
and aborting an already started request. A durable authorization with no HTTP
after budget expiry remains held, with no fabricated `not_submitted` finality;
the current protocol does not authorize releasing a hold once that marker exists.
Portable execution/legacy-worker/provider checks also passed (52 tests).

Fresh independent GPT-6.1 Sol high review approved the final bounded source after
both deadline defects were fixed. The reviewer independently executed 13 native
route cases, 24 execution cases, two provider cases, and its unchanged locked-row
and delayed-COMMIT reproductions. Root separately reran the native route and
execution suites: 37 passed, zero skipped. Final source hashes and controlled
prerequisites are recorded in `public-source-research-evidence.json`.

Run the native suite only with both the dedicated
`PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL` and an operator-created matching
`NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST`. The fixture checks the actual database
identity, uses a random owned schema and removes that schema in cleanup. No live
provider calls, production database changes, deployment, commits or PR writes
were performed by this implementation lane.
