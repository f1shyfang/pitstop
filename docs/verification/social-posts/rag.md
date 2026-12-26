# Social posts with Dataset examples

**Rollout decision — pending.** Keep `rag` disabled until the evidence below is signed for one named internal workspace and deployment. Approval for `brand_only` is independent. A green contract test does not approve source material, live spending or production use.

## Reproduce the local checks

The integration base is `main` at `e34b8676`, including the worker upgrade fix in #226, readiness in #227 and Studio in #228.
Verify the exact integrated revision containing the route-local R2 adapter and worker cleanup, the Studio client and all server dependencies. Record the commit, build ID and test output together. Replace earlier evidence if a dependency changes.

Use a disposable PostgreSQL server with pgvector. Point `TEST_DATABASE_URL_UNPOOLED` at a local control database named `test_social_qr` on `127.0.0.1` with an explicit port and no query parameters. The test role needs permission to create temporary databases. Run from the repository root.

```sh
git rev-parse HEAD
pnpm --filter web exec vitest run src/test/social-posts/rag.postgres.test.ts
```

Require all five scenarios to execute. A skipped suite provides no release evidence. The shared test fixture applies migrations to fresh databases and exercises the route-local services. It simulates the external Clerk session and Gateway HTTP responses. Identity, the owner decisions, exact-vector and keyword retrieval, worker dispatch, revision handling and Billing use the application code and native transactions. The synthetic posts carry explicit test permissions. No real corpus, provider credentials or live spend are needed.

| Scenario | Required observations |
| --- | --- |
| Workspace and platform | GET returns private, uncached results. An anonymous or unrelated caller gets no modes. Sparse, wrong-platform, incompatible or exhausted retrieval leaves an eligible `brand_only` workspace usable. GET consumes no calls or quotes. |
| Successful paid journey | Explicit consent, one embedding, one relevance and conflict review, exact preview confirmation, three drafts and three validation results, selection, acceptance and exact export. Repeating the preparation request does not create another hold. The two fixture actions settle once each. Revoking a recording blocks subsequent export. |
| Revocation during preparation | Revoke external processing after ranking. Repeated worker polls cannot submit a checker request, expose candidates, publish a preview or create a second charge. Retain unresolved payment evidence for reconciliation. |
| Independent stop | Disable only the workspace's `rag` rollout. GET removes that choice. An explicitly requested `brand_only` journey completes with zero Dataset allowance consumed. |
| Queued retrieval during shutdown | Disable retrieval with an older RAG operation queued. With one worker slot, serve a newer text-only request, preserve workspace health and release the cancelled hold without consuming Dataset allowance. |

Before rollout, verify [erasure after Dataset revocation](https://github.com/f1shyfang/pitstop/pull/224#discussion_r5060239036), [ranking when excluded recordings occupy the first results](https://github.com/f1shyfang/pitstop/pull/225#discussion_r5060230332) and [allowance handling when exclusions leave too few examples](https://github.com/f1shyfang/pitstop/pull/225#discussion_r5060230374). These review findings need separate evidence beyond the five local cases.

## Release record for `rag`

Each item is pending until the responsible owner attaches dated evidence for the tested build. Store references and non-sensitive counts here. Keep credentials, prompts, excerpts and private outputs out of logs and release notes.

| Evidence | Required sign-off | Status |
| --- | --- | --- |
| Integrated commit, deployment ID, workspace, platform, Brand subject, actor grants and binding | Workspace owner and release owner | Pending |
| Native checks above, concurrent independent workers, restart and reconciliation, SDK transport, lint, typecheck, regression suite and production build | Engineering | Pending |
| Authenticated Studio browser journey on an isolated staging instance, including stop and reauthorization | QA and workspace owner | Pending |
| Permissioned corpus with evidence rights, current model, vector dimensions, tokenizer, policy, rubric and evaluation report | Dataset owner, model owner and two reviewers | Pending |
| Catalog pricing, workspace allowance, spending ceiling and delivery settlement policy | Funding and Billing owners | Pending |
| Retention, erasure, incident response, monitoring, independent disablement and named rollback operator | Data and operations owners | Pending |

Before any live evaluation, obtain explicit corpus and spend approval. Freeze the models, policy and rubric. Score at least 50 held-out briefs, including at least 25 each on X and LinkedIn, plus a separate negative suite. Include first-attempt failures and report results by mode and platform. Require at least 80% of briefs to yield a usable result needing at most minor edits, zero unauthorized disclosures and zero unsupported material claims in results eligible for acceptance or export.

Stage first. Monitor queue age, ambiguous delivery, blocked sources, allowance use, cost and cleanup without sensitive text. Prove that disabling `rag` stops new admission and dispatch while preserving existing-effect settlement, erasure and any independently approved `brand_only` workflow. Obtain explicit approval for the named workspace before changing its rollout. Do not infer a broader release.

See the [production integration contract](../../social-post-ports.md#production-integration-contract-track-k) for transaction guards, model budgets and retention.

## Authenticated browser check

Before using the browser harness, obtain workspace, corpus and funding
approval. Use an isolated HTTPS staging host and a designated test user.
Supply the exact VERIFY_SOCIAL_STAGE_ORIGIN and VERIFY_SOCIAL_STAGE_HOST,
VERIFY_SOCIAL_ACTOR_ID, VERIFY_SOCIAL_WORKSPACE_ID and
VERIFY_SOCIAL_WORKSPACE_NAME. Set VERIFY_SOCIAL_MAX_UNITS to the approved
aggregate ceiling. Set VERIFY_TOOLS_DIR to an absolute Playwright directory
and VERIFY_SOCIAL_EVIDENCE_DIR to a fresh private path outside the repository.
Only after approval, use VERIFY_SOCIAL_BROWSER_MODE=rag and
VERIFY_SOCIAL_SPEND_APPROVED=YES for this command.

```sh
pnpm --filter web exec vitest run test-harness/social-posts/rag.browser.test.ts
```

Sign in manually and select the approved workspace in Studio Create.
Require the example preview, individual validation, exact selection, export
and persisted acceptance. Do not attach session data or example text to the
release record. A skipped opt-in test leaves browser acceptance pending.
