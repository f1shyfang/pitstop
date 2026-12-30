# Social generation operator runbook

## Default state

Leave both modes off until their separate release records have named approvals.
A successful test, a configured provider or an active subscription alone
cannot authorize rollout. Deploy the reviewed tree including the retrieval
adapter, worker, cleanup and Studio. Do not deploy a dependency-only base branch.

## Staging and startup

1. Identify the build, deployment ID, workspace, actor, Brand subject and
   platform. Verify the backup, restore and retention policy. Apply reviewed
   migrations through 0062 and validate the empty-install and upgrade paths.
   Do not backfill permissions. Check enabled Dataset binding, current Clerk
   membership and distinct read, write and generate grants. The workspace
   owner must attest processing and public use for each fact, the complete
   mandatory rule set and the default subject and platform.
2. Configure SOCIAL_DEPLOYMENT_ID, SOCIAL_POLICY_VERSION,
   SOCIAL_SETTLEMENT_POLICY_VERSION and a positive
   SOCIAL_HEALTH_MAX_AGE_SECONDS. Pin the approved generator, checker,
   served identities, prompt, schema, tokenizer, context window and framing
   reserve through SOCIAL_GENERATION_MODEL_MANIFEST. Supply matching
   SOCIAL_GENERATION_MODEL_EVIDENCE from authorized synthetic staging calls
   and configure the selected transport. Gateway uses a server Gateway key
   or current OIDC credential. Direct Mistral setup is covered below. Keep
   secrets out of evidence. Confirm the actual prompt fits the validation reserve.
3. Confirm the funding link, paid subscription, feature grants and available
   credits. Require approved prices for prepare, generate, refine and validate.
   Check request hash eligibility, expiry, replay and exact settlement with
   the Billing owner. Recovery preparation uses the preparation price.
4. For text-only staging disable retrieval. For retrieval staging separately
   check DATASETS_ENABLED, DATASET_EMBEDDING_MODEL, DATASET_MAX_AI_CALLS,
   SOCIAL_GENERATION_EMBEDDING, index dimensions, provider receipt identities,
   current recording permissions and approved corpus evaluation. Require at
   least two distinct eligible examples on the exact platform.
5. Configure the scoped internal runner with INTERNAL_JOB_TOKEN and
   creative.jobs.run in INTERNAL_JOB_SCOPES. Point CREATIVE_RUNNER_URL at
   the deployment's HTTPS /api/internal/creative/runner endpoint. Schedule
   bounded calls, for example the command below, frequently enough to stay
   inside the approved health interval and queue deadline. Verify the media
   queue also drains. The CLI does not schedule itself.

```sh
node apps/web/scripts/creative-runner.mjs --limit 10 --batches 1
```

6. Only after staging approval, record the named workspace, deployment,
   explicit mode choices, reviewer ID and approval time in the rollout
   control. Verify fresh worker and settlement checks, including model,
   social-text-v1 stage plan and settlement version. Never populate health
   manually to clear a blocker. Check the signed-in capability response
   again after every grant or rollout change. Verify absence of quotes,
   provider calls and ledger changes on GET.

## Direct Mistral staging

Set `MISTRAL_API_KEY` in the server environment. To select direct Mistral
for generation, refinement, preparation and validation, add
`"transport": "mistral"` to both the reviewed model manifest and the
staging evidence. Omitting the field keeps Gateway routing. Each text pin
must specify `"provider": "mistral"`, a requested ID of the form
`mistral/<native-model-id>` and the exact native `servedId` observed during
staging. Confirm structured JSON output at all three stages. The runtime
prefixes the stored manifest version with `mistral:` so queued Gateway work
cannot change transports. Renew health checks for this version.

Mistral validation returns verbatim claim quotes. The adapter requires a
unique exact match in the normalized candidate and derives Unicode code
point offsets before running the shared validation checks. Record the
validated result with offsets in the staging evidence. Test preparation,
generation and validation for each intended platform with its reviewed
framing reserve. LinkedIn needs room for a 3,000-character candidate.

For retrieval with a Mistral index, use the same manifest version and pin
`mistral/mistral-embed` with provider `mistral`, served ID `mistral-embed`
and 1024 dimensions. Check staging evidence includes the embedding response
ID from the body or the provider's `x-request-id` header. A missing ID leaves
the delivery unverified. A retained OpenAI index still needs its matching
OpenAI embedding pin and Gateway credentials. Changing embedding spaces
requires a compatible index. Verify retrieval separately before rollout.

## Workspace rollout control

Production remains disabled. A dry run issues a proposed change only. Use the
reviewed CLI in a protected release job with a deployment-specific direct
`DATABASE_URL_UNPOOLED`, pinned `SOCIAL_DEPLOYMENT_ID` and the independent
release signer's Ed25519 public key in PEM format in
`SOCIAL_ROLLOUT_PUBLIC_KEY`. Protect all three settings against operator
overrides. Restrict database access to reading the scope, locking the owner
and membership, changing rollout rows and appending audit records. The job
has no reason to write health. Keep private signing material outside the job.
Provision and rehearse the emergency approval path before any release.

1. In the protected job, request a read-only plan for the current workspace
   owner. Choose `brand_only`, `rag` or `both` for a stop. Only a single mode
   can be enabled per approval. With no prior row both modes start off.
   To rotate deployments, stop both on the original deployment first.
   Then request a separate signed `both transfer` on the new deployment.
   Verify the original deployment ID in the plan. Transfer requires both
   flags off and leaves them off. Any enablement needs a fresh approval.

   ```sh
   node apps/web/scripts/social-rollout.mjs "$WORKSPACE_ID" "$SOCIAL_DEPLOYMENT_ID" "$OWNER_ID" rag stop
   ```

2. Independently authenticate the owner and verify the deployment, action,
   both previous and proposed flags, change ID and issuance time. Require the
   [release register](social-production-decisions.md) and mode-specific GO
   decision for `enable`. For a stop follow the approved incident procedure.
   Have the release signer sign the exact UTF-8 bytes of the single compact
   JSON line without its final newline. Retain the signed record externally.
   Return an envelope with the original JSON object in `plan` and its
   standard base64 Ed25519 signature in `signature`.
3. Within five minutes of plan issuance repeat the same arguments with
   `--apply`, passing the envelope on standard input. If refused, reread the
   live state and investigate before obtaining a new approval. Do not retry a
   stale plan. Owner membership, prior flags, reviewer and exact approval time
   are checked again under lock. The change ID is also the ID of the atomic
   `creative.social_rollout.changed` audit event.

   ```sh
   node apps/web/scripts/social-rollout.mjs "$WORKSPACE_ID" "$SOCIAL_DEPLOYMENT_ID" "$OWNER_ID" rag stop --apply < "$SIGNED_CHANGE"
   ```

4. After commit read capabilities again with a fresh authorized GET. Check
   that no new intent for a stopped mode appears. Keep settlement, expiry and
   cleanup running. A stop cannot recall a request already submitted.

### Isolated stop drill

Use a disposable loopback PostgreSQL database with pgvector, an explicit port
and `TEST_DATABASE_URL_UNPOOLED` ending in `/test_social_j`. The test creates
and drops private databases, generates ephemeral signing keys and simulates
Clerk and Gateway. It runs the application route and worker. The default web
test glob omits this operator script, so run the explicit suite from the repo
root and require five passes with no skips.

```sh
pnpm --filter web exec node --input-type=module -e '
  import { startVitest } from "vitest/node"
  const path = "scripts/social-rollout.test.mjs"
  const suite = await startVitest("test", [path], {
    run: true, watch: false, include: [path], passWithNoTests: false
  })
  await suite.close()
'
```

## Authenticated evidence

Start with the [signed-in disabled rehearsal](../scripts/workflow/staging.md#signed-in-rehearsal-with-both-modes-off).
Keep both modes off. This step verifies identity, X defaults and refusal to
generate. Only proceed below with separate approval for a paid run.

Use the real Clerk form on the designated isolated staging deployment.
Use a fresh browser and a UI-created test workspace. The repository's
verify-slowlane local launcher isolates data but does not supply a paid
social deployment. Do not import a session or override responses. The
operator must approve the exact mode, data and cumulative spend ceiling
before the opt-in test. Use one mode per invocation.

| Setting | Value required by the browser tests |
| --- | --- |
| VERIFY_SOCIAL_BROWSER_MODE | brand_only or rag |
| VERIFY_SOCIAL_STAGE_ORIGIN and VERIFY_SOCIAL_STAGE_HOST | Exact HTTPS origin and matching isolated staging hostname |
| VERIFY_SOCIAL_ACTOR_ID | Application user UUID |
| VERIFY_SOCIAL_WORKSPACE_ID and VERIFY_SOCIAL_WORKSPACE_NAME | Approved test workspace UUID and visible name |
| VERIFY_SOCIAL_BRAND_ID, VERIFY_SOCIAL_PRODUCT_ID and VERIFY_SOCIAL_SPEAKER_ID | For X Brand-only pin the exact Brand UUID. Omit product and speaker only if absent from the default subject. |
| VERIFY_SOCIAL_MAX_UNITS | Approved cumulative positive integer limit |
| VERIFY_SOCIAL_SPEND_APPROVED | YES only after actual approval |
| VERIFY_TOOLS_DIR | Absolute tool directory containing Playwright |
| VERIFY_SOCIAL_EVIDENCE_DIR | Fresh private directory outside the repository with an existing parent |
| CHROMIUM_EXECUTABLE_PATH | Optional compatible browser executable |

Run the matching browser file using the web Vitest runner. Sign in and
select the intended workspace in the new browser, then open /studio/create.
Require exact quote review, consent, preview, three variants, current
validation, acceptance and byte-for-byte export. Keep the evidence directory
restricted. Retain only approved noncontent evidence. Investigate any prior
hold before repeating an interrupted journey.

## Stop and recovery

- Disable the affected workspace mode immediately for new work. For a
  common failure disable both. Verify the next GET drops the disabled mode
  and check no new submission intent appears. Revoke invalid sources and
  confirm export is quarantined. Keep the worker running for outstanding
  receipts, expiry and cleanup. Preserve the approved policy for existing
  effects.
- Monitor queue age, heartbeat expiry, ambiguous attempts, unresolved
  reservations, spend and cleanup backlog by workspace. Page the named
  operations owner on stale health, unexplained usage or stuck settlement.
  Do not log private content, provider credentials or session data.
- Correlate the operation ID, hold, request and input hashes, lease, attempt
  and provider identity under the authorized reconciliation scope. Capture
  only verified delivery and release only confirmed failure. Keep uncertain
  effects pending for authorized evidence review. Do not resubmit or
  manufacture evidence. A stopped worker, missing output or timeout cannot
  prove non-submission.
- Preserve ledger evidence and replay tombstones across rollback. Follow
  approved erasure and backup handling. Check diagnostic partial cleanup
  within 24 hours. Restore service only after the named owner verifies the
  cause is resolved and repeats the affected mode's release record.
