# Brand-only verification

**NO-GO · PENDING_HUMAN_APPROVAL** for both X and LinkedIn. Production
stays off. No workspace, reviewers, live usage or provider spend have
been approved by this record. Any later production decision is separate
and limited to one named internal workspace with retrieval off.

## Local evidence on 2026-12-26 UTC

The [tested Q merge at 9fa856be](https://github.com/f1shyfang/pitstop/commit/9fa856be3b96e47d4b46b668990f9d721354382e)
includes [NATIVE at f46e2964](https://github.com/f1shyfang/pitstop/commit/f46e2964dec2e1787f89a5bb11611f53598bb119).
The [native suite](../../../apps/web/src/test/social-posts/brand-only.postgres.test.ts)
passed all five cases without skips on disposable PostgreSQL 18.7
databases with pgvector.
It runs journaled migrations, Identity, Brand, Creative, the worker and
Billing locally. Clerk sessions and Gateway responses are simulated.
The facts, credits and catalog are synthetic. A worker batch started by
a test supplies no evidence of a recurring staging trigger.

Use a dedicated loopback control database named `test_social_q` on
127.0.0.1 with an explicit port, no URL parameters and permission to create
databases. Set `TEST_DATABASE_URL_UNPOOLED` privately. The second command
tests the two platform guards without starting a browser.

```sh
pnpm --filter web exec vitest run src/test/social-posts/brand-only.postgres.test.ts
env -u VERIFY_SOCIAL_BROWSER_MODE pnpm --filter web exec vitest run test-harness/social-posts/brand-only.browser.test.ts
```

| Native case | Required observation |
| --- | --- |
| Two isolated workspaces | Keep RAG off, Dataset allowance zero and example/vector tables unavailable. Each tenant gets three checked posts, persisted acceptance, exact export and two captured units. Cross-tenant reads and revoked exports fail. No embedding attempts occur. |
| Failed rollout transaction | Roll back the stop, verify capability recovery, remove model evidence and require denial with no provider or ledger operation. |
| Partial brief and queued stop | A topic-only patch preserves omitted fields. Exact replays retain one head and one quote. Changed inputs conflict. Stop before dispatch and cancel twice. Keep the hold until the original settlement policy is restored, then release once. |
| Refinement and edit | Rotate only the embedding configuration. Replay the exact refinement quote and submission after publication and again after editing the child. Reject changed instructions, quote substitution and obsolete export. Both status reads show only current heads and checks. Three quotes, three captures and seven simulated calls cover the entire journey. |
| Recovery and removal | Adopt the reviewed recovery context. The superseded run exposes only safe metadata. Revoke read and generate, unbind Dataset, then erase twice with write alone. Confirm removal of drafts, work, contexts, briefs and acceptance. Only the required redacted completion evidence and financial effects survive in the inspected results and ledger. |

The third and fourth cases cover the prior [brief patch](https://github.com/f1shyfang/pitstop/pull/223#discussion_r5060237356),
[run status](https://github.com/f1shyfang/pitstop/pull/223#discussion_r5060237396)
and [replay](https://github.com/f1shyfang/pitstop/pull/223#discussion_r5060237455)
findings. The [shared native cases](../../../apps/web/src/test/social-posts/social-production.postgres.test.ts)
cover cold-start health, owner grants, GET isolation and competing workers.
The [LinkedIn case](../../../apps/web/src/test/social-posts/linkedin.postgres.test.ts)
requires the reviewed v2 prompt and new worker health. Run those cases with
`test_social_j` on the same candidate. A disabled X rehearsal such as
[#266](https://github.com/f1shyfang/pitstop/pull/266) cannot establish live
readiness for either platform.

## Authenticated staging

**PENDING_HUMAN_APPROVAL**. The local harness run passed two configuration
checks and skipped the one paid journey. Both live platform results are
missing. Follow the [operator runbook](../../social-generation-runbook.md)
and [operations checklist](operations.md). Verify the deployment and commit
against the trusted release inventory. Use two isolated staging workspaces,
real owner configuration and distinct grants. Require retrieval disabled,
zero Dataset allowance, a verified recurring worker and funded limits.
Verify denial with partial grants before authorizing any spend. Keep a
separate, cumulative ceiling across both platform runs and all workers.

After dated authorization, run the browser file once per approved platform
with `VERIFY_SOCIAL_BROWSER_MODE=brand_only`, a fresh private evidence
directory, and all runbook settings. Pin these additional values before
launching the [harness](../../../apps/web/test-harness/social-posts/brand-only.browser.test.ts).

| Setting | Required value |
| --- | --- |
| `VERIFY_SOCIAL_PLATFORM` | `x` or `linkedin` for this invocation |
| `VERIFY_SOCIAL_BRAND_ID` | Exact approved Brand profile UUID |
| `VERIFY_SOCIAL_PRODUCT_ID` | Exact product UUID or the literal `none` for null |
| `VERIFY_SOCIAL_SPEAKER_ID` | Exact speaker ID or the literal `none` for null |
| `VERIFY_SOCIAL_BUILD_SHA` | Full lowercase 40-character commit SHA of the deployed build |
| `VERIFY_SOCIAL_DEPLOYMENT_ID`, `VERIFY_SOCIAL_APPROVAL_REF` | Opaque noncontent references using letters, digits, dots, underscores or hyphens, at most 120 characters each |

Use real Clerk sign-in in the fresh browser. Match the selected actor and
workspace, platform and full subject. Inspect the saved brief, both quotes,
explicit consent, zero-example preview, exact confirmation and three valid
posts. Check the selected revision, byte-for-byte export and persisted
acceptance after reload. Confirm one ledger effect per operation and zero
embedding usage independently. After an interruption, reconcile existing
holds before approving another attempt.

The result records operator-supplied build and approval labels. Verify these
labels separately against the actual deployment. Keep dated references to
the named workspace, actor, subject, grants, reviewers, signed approvals and
worker records in the restricted release register. Retain only the sanitized
result and the public control's screenshot and ARIA snapshot. Exclude
sessions, prompts, drafts, downloaded text, credentials and account images.

## Release register

| Missing evidence | Required owners | Status |
| --- | --- | --- |
| Exact integrated SHA, build ID, deployment, platform, workspace, subject, grants and timestamp | Release and workspace | PENDING_HUMAN_APPROVAL |
| X and LinkedIn sign-in, live Gateway delivery, three validations, export and reload | QA and model | PENDING_HUMAN_APPROVAL |
| Frozen pins, policy and rubric, permissioned evaluation and negative suite | Brand, model and two named reviewers | PENDING_HUMAN_APPROVAL |
| Four prices, negative outcomes, cumulative ceiling, ledger, unresolved holds and original-policy settlement | Billing and funding | PENDING_HUMAN_APPROVAL |
| Scheduled worker, restart, concurrent claims, scoped health, stop, rollback and restore drills | QA and operations | PENDING_HUMAN_APPROVAL |
| Active cleanup after unbinding, retention and backups, alerting and incident authority | Data and operations | PENDING_HUMAN_APPROVAL |

Before scoring, freeze the [evaluation contract](../../social-production-decisions.md).
Use at least 50 permissioned held-out briefs for this mode with at least
25 each for X and LinkedIn. Record first-attempt failures and negative tests
separately. Report per-platform counts and reviewer decisions. Require at
least 80% usable with at most minor edits, zero unauthorized disclosures
and zero unsupported material claims in results eligible for acceptance
or export. No live briefs were scored. Scores remain unknown.
