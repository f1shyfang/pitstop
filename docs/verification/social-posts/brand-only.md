# Brand-only verification

**Decision pending.** Keep production activation off. No workspace or
operator has been approved by this record. The first possible rollout is
limited to one explicitly named internal workspace with retrieval disabled.

## Local evidence

The integration base is `main` at `e34b8676`, including the worker upgrade
fix in #226, readiness in #227 and Studio in #228. The suite creates disposable native
databases, applies the migrations and exercises the real server, repositories,
scheduler and credit ledger. Only the external Clerk session and Gateway
transport are simulated. Synthetic facts and test prices confer no approval.

Use a loopback PostgreSQL instance with pgvector and database creation
permission. Set TEST_DATABASE_URL_UNPOOLED to the local test_social_q control
database on 127.0.0.1 with an explicit port and no URL parameters.

```sh
pnpm --filter web exec vitest run src/test/social-posts/brand-only.postgres.test.ts
pnpm --filter web exec vitest run test-harness/social-posts/brand-only.browser.test.ts
```

Require four native cases. The first uses two workspaces with the example
and vector tables unavailable. It checks tenant isolation, replay, review,
three validated variants, exact selection, acceptance, export, reconnect,
revocation and one settlement per operation. The second checks rollback and
missing model evidence. The third stops queued work, rejects changed replay
inputs and verifies repeated cancellation releases the hold after restart.
The fourth refines one selected variant, preserves the three active heads and
rejects the original export.

The [operator runbook](../../social-generation-runbook.md) describes the
separate opt-in authenticated browser check. A skipped browser case is a
missing release prerequisite. No live model or commercial approval follows
from these local tests.

Before rollout, verify that a partial brief edit preserves omitted fields and
that both the original run and a replayed refinement remain readable after
refinement. Track the [brief edit](https://github.com/f1shyfang/pitstop/pull/223#discussion_r5060237356),
[run status](https://github.com/f1shyfang/pitstop/pull/223#discussion_r5060237396)
and [replay](https://github.com/f1shyfang/pitstop/pull/223#discussion_r5060237455)
review findings separately from the four local cases.

## Release record

| Evidence to attach | Named approver | Status |
| --- | --- | --- |
| Commit, build ID, deployment, workspace, platform, subject, grants, timestamp | Release and workspace owners | Pending |
| Real sign-in, Studio export, restart, rollback, competing workers and scoped health | QA and operations owners | Pending |
| Permissioned held-out evaluation and separate negative suite | Brand and model owners, two reviewers | Pending |
| Prices, cumulative spend, holds and settlement | Billing and funding owners | Pending |
| Erasure, retention, incident response, monitoring and rollback authority | Data and operations owners | Pending |

Freeze the model, policy and rubric before authorized scoring. Use at least
50 held-out briefs including 25 per platform. Include first-attempt failures,
break results down by platform and mode, and require at least 80% usable
with at most a minor edit. Require zero unauthorized disclosures and zero
unsupported material claims in acceptance or export eligible results. The
current UTF-8 input budget blocks LinkedIn. Report that gap and keep it off
until verified. Do not replace missing evidence with X results.
