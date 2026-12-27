# Wave 2 · X staging operator checklist

**Blocked for both modes.** This checklist records prerequisites and evidence. The DAG cannot turn on a mode, invoke a live provider or grant approval. Keep the defaults off, including after successful tests. Follow the [operator runbook](../../docs/social-generation-runbook.md) and [deployment prerequisites](../../docs/social-post-generation-implementation.md#deployment-prerequisites). Keep LinkedIn drafting, private outbound, public access and production outside these pilots.

## Signed-in rehearsal with both modes off

This is the first browser step. It creates no quote, accepts no spend cap and never sends a chat message. The local database test uses simulated authentication and cannot attest to the deployed workspace.

1. Ask the deployment owner to identify a quiet, UI-created test workspace on an isolated staging build. Record the operator, release SHA, deployment ID, UTC window and rollback contact in the restricted pilot record. Confirm both overrides are off and each default is false. Leave them off throughout.
2. In a private shell, export `VERIFY_SOCIAL_STAGE_HOST` and the matching `VERIFY_SOCIAL_STAGE_ORIGIN` (exact HTTPS origin, no trailing slash). Set `VERIFY_SOCIAL_ACTOR_ID` to the application user UUID. Export `VERIFY_SOCIAL_WORKSPACE_ID`, `VERIFY_SOCIAL_WORKSPACE_NAME` and `VERIFY_SOCIAL_BRAND_ID` for the assigned target. For the exact default X subject set `VERIFY_SOCIAL_PRODUCT_ID` and `VERIFY_SOCIAL_SPEAKER_ID` when present. Unset each absent field. Keep credentials and evidence outside Git.
3. From the repository root, install the pinned browser tools and check the inputs offline. Provide an installed Chromium via `CHROMIUM_EXECUTABLE_PATH` or install the pinned Playwright browser. Use a private parent directory outside the checkout. The final directory must not exist.

```sh
npm ci --ignore-scripts --prefix .slowlane/e2e-tools
export VERIFY_TOOLS_DIR="$PWD/.slowlane/e2e-tools"
export VERIFY_SOCIAL_EVIDENCE_DIR="$(mktemp -d)/disabled"
export VERIFY_SOCIAL_BROWSER_MODE=disabled
unset VERIFY_SOCIAL_SPEND_APPROVED VERIFY_SOCIAL_MAX_UNITS
pnpm --filter web exec tsx test-harness/social-posts/check-disabled.ts
```

4. Stop unless the preflight returns `inputs-checked`. It checks only local configuration. Have the database operator capture the [read-only snapshot](../../apps/web/test-harness/social-posts/disabled-audit.sql) before and after the browser run. With the approved read-only staging service configured in `PGSERVICE`, run this from the repository root for each snapshot.

```sh
{
  printf '%s\n' 'BEGIN READ ONLY;' 'PREPARE pilot(uuid,uuid,uuid) AS'
  cat apps/web/test-harness/social-posts/disabled-audit.sql
  printf '%s\n' "EXECUTE pilot(:'workspace', :'actor', :'brand');" 'ROLLBACK;'
} | psql -X -v ON_ERROR_STOP=1 -d "service=${PGSERVICE:?}" \
    -v workspace="${VERIFY_SOCIAL_WORKSPACE_ID:?}" \
    -v actor="${VERIFY_SOCIAL_ACTOR_ID:?}" -v brand="${VERIFY_SOCIAL_BRAND_ID:?}"
```

5. Require all three booleans to be true, including `both_off`. Check the owner’s processing and public-use attestations separately. An unavailable API response alone can also mean a broken dependency. Run only the disabled browser file on a desktop with a visible display.

```sh
pnpm --filter web exec vitest run --no-passWithNoTests test-harness/social-posts/disabled.browser.test.ts
```

6. Sign in through Clerk in the new browser, choose the designated workspace and open `/studio/create` within three minutes. Let the test check the active user, workspace, X subject, empty capability list, disabled Studio and insertion of a Guido suggestion into an unsent draft. Do not send or approve anything.
7. Take the second snapshot. Require unchanged social operation, attempt, quote, Billing operation, allocation and ledger counts, both flags still off, zero provider activity in operator telemetry, zero observed writes to the monitored APIs and a passing private `result.json`. Record each result separately. Treat skips, missing data, mismatches and unrelated activity as inconclusive. Stop here. A successful rehearsal never authorizes a paid run.

## Before either separately authorized paid run

- [ ] Assign an operator, workspace owner, Billing contact, reviewer and rollback owner. Record the exact staging origin, release SHA, deployment ID, workspace UUID and name, application actor UUID, Brand subject, platform X, mode, UTC window and restricted evidence location. Use a UI-created test workspace. Confirm restore, retention and erasure procedures.
- [ ] Verify clean and upgraded schemas against the full reviewed ledger, including Social 0061 and [outbound 0062](../../docs/linkedin-outbound-recovery.md). Confirm the 0061 rollout defaults remain false after upgrade. Stop if the database used the unmerged outbound 0046 from #26. Never deploy a stale migration or manually backfill grants. Confirm Identity binding, Clerk membership and distinct read, write and generate grants. Check owner attestations for processing, public use, complete rules, default platform and subject.
- [ ] Pin deployment, policy, settlement, model, served identities, prompt, schema, tokenizer, framing and context limits. Check matching approved synthetic model evidence and secret availability without printing credentials. Verify validation reserve. Preserve approved historical verifier settings in SOCIAL_SETTLEMENT_HISTORY before rotating a model.
- [ ] Confirm active funding, subscription, credits, feature grants, prices for preparation, generation, refinement and validation, quote expiry and replay behavior. Obtain explicit named permission for this mode, data, providers and **cumulative** call, currency and unit ceilings. Include earlier attempts, optional actions and unresolved holds. Stop if remaining headroom is uncertain.
- [ ] Verify the scoped Creative runner, HTTPS endpoint, bounded schedule, media drain, fresh heartbeat and settlement health for this deployment, model, social-text-v1 plan and policy. Never synthesize health. Check capabilities before and after changes. GET must create no quote, dispatch or ledger entry.
- [ ] With named staging authorization only, scope the temporary test setting to the designated workspace and mode. Use a fresh browser, real Clerk sign-in and no session injection, route overrides or automatic retry. Check the selected identity and workspace before approving a quote.

## Paid browser evidence

Set the exact HTTPS `VERIFY_SOCIAL_STAGE_ORIGIN` and matching isolated `VERIFY_SOCIAL_STAGE_HOST`, `VERIFY_SOCIAL_ACTOR_ID`, `VERIFY_SOCIAL_WORKSPACE_ID`, `VERIFY_SOCIAL_WORKSPACE_NAME`, `VERIFY_TOOLS_DIR` containing Playwright and a unique absolute `VERIFY_SOCIAL_EVIDENCE_DIR` outside Git with an existing private parent. For Brand-only, pin the same exact Brand, product and speaker values as above. Only after approval set `VERIFY_SOCIAL_SPEND_APPROVED` to `YES` and `VERIFY_SOCIAL_MAX_UNITS` to the approved remaining positive integer ceiling. Record actual spend separately. Run one matching file from the repo root. A skip supplies no evidence.

### 1 · Brand-only

- [ ] Disable retrieval. Verify Brand-only availability and the absence of example reads, embeddings and example charges.

```sh
VERIFY_SOCIAL_BROWSER_MODE=brand_only pnpm --filter web exec vitest run --no-passWithNoTests test-harness/social-posts/brand-only.browser.test.ts
```

- [ ] Open /studio/create after sign-in. Submit the approved X brief, inspect the quote and require explicit consent. Confirm Brand facts and rules with zero examples. Approve generation separately. Require three alternatives, current checks, explicit selection and acceptance, then compare the exported bytes with the accepted text. Confirm reopening and exact settlement. Record the private result and any error.

### 2 · Retrieval

- [ ] Require a separate authorization, cap and fresh evidence directory. Verify DATASETS_ENABLED, call limit, embedding manifest and served identity, dimensions, index freshness, recording rights, approved evaluation and at least two distinct eligible X examples. Stop if corpus acceptance is missing.

```sh
VERIFY_SOCIAL_BROWSER_MODE=rag pnpm --filter web exec vitest run --no-passWithNoTests test-harness/social-posts/rag.browser.test.ts
```

- [ ] Repeat the complete X journey. Confirm same-platform sources and no silent fallback. If exclusion controls are deployed, remove a reference and require a fresh quote and review. Reject fewer than two eligible references.
- [ ] Perform independent operator checks in approved fixtures. Revoke a source or grant and confirm stale context cannot dispatch or export. Verify permitted retirement. Cancel before dispatch and confirm no submission and release of the unused hold. On interrupted dispatch reconcile attempts, reservations and receipts without resubmitting. Verify replay creates no duplicate charge.

## Rollback and decision

- [ ] Disable retrieval and confirm it disappears from capabilities and cannot submit. Independently authorized Brand-only must remain available. Then disable Brand-only and confirm no new work in either mode. Verify another workspace was unaffected. Stop both immediately on a common failure.
- [ ] Keep settlement, expiry and cleanup running. Correlate request and input hashes, operation, attempt, lease, reservation and provider receipt IDs. Capture only verified delivery, release only confirmed failure and hold unknown effects for authorized review. Preserve replay tombstones and ledger history. Check cleanup inside 24 hours and escalate stale health, unexplained usage or backlog.
- [ ] Restrict result.json and browser captures. Keep prompts, screenshots, private content, sessions and secrets out of Git. Record approved noncontent references, errors, units quoted and captured, amounts released and pending, rollback timestamps and owner. Clear spend approval and test settings. Investigate previous charges before any retry.
- [ ] Complete a separate record per workspace, build and mode. Require named approvals with UTC timestamps and evidence before any later rollout decision. A changed configuration or failed rollback requires renewed verification.

| Workspace / build | Mode | Staging evidence / cap / actual | Rollback result and owner | Workspace, product, operations and Billing reviewers / UTC | Decision |
| --- | --- | --- | --- | --- | --- |
| Unassigned | brand_only | Missing | Pending | Pending | Off |
| Unassigned | rag | Missing | Pending | Pending | Off |
